#!/bin/bash
# Install or update JobFinder on a Mac. In Terminal:
#   curl -fsSL https://github.com/magnanijeevesh/JobFinder/releases/latest/download/install.sh | bash
# It needs no administrator password. Your CV, search settings, job list and resumes are not touched.
set -euo pipefail

main() {
    local url="https://github.com/magnanijeevesh/JobFinder/releases/latest/download/JobFinder-Setup.zip"
    # These variables are for testing.
    local target="${JOBFINDER_FOLDER:-$HOME/JobFinder}" package="${JOBFINDER_PACKAGE:-}"
    local parts="$HOME/Library/JobFinder" notes=() first_cv=no
    local log="$HOME/Library/Logs/JobFinder/install.log"

    fail() { printf '\nSetup stopped: %s\n' "$1" >&2; exit 1; }
    step() { printf '\n== %s\n' "$1"; }
    # fetch <address> <file> <sha256>: a file that does not match is not used.
    fetch() {
        curl -fL --retry 3 --progress-bar -o "$2" "$1" || fail "a download failed. Check the internet connection and run this again."
        [ -z "${3:-}" ] || [ "$(shasum -a 256 "$2" | cut -d' ' -f1)" = "$3" ] || fail "a downloaded file is damaged. Run this again."
    }

    [ "$(uname -s)" = Darwin ] || fail "this installer is for Macs. On Windows use install.ps1."
    [ "$(sw_vers -productVersion | cut -d. -f1)" -ge 14 ] || fail "JobFinder needs macOS 14 or newer."
    ! pgrep -f "$target/local-ai/gui/server.mjs" > /dev/null || fail "JobFinder is open. Close it, then run this again."

    local node_arch node_sum uv_arch uv_sum
    if [ "$(sysctl -n hw.optional.arm64 2>/dev/null || echo 0)" = 1 ]; then
        node_arch=arm64 node_sum=61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515
        uv_arch=aarch64 uv_sum=9f29a3f22aff771cb5695eb5e3f77e359177e6d09ea0278b0aa3928ec6b63fb1
    else
        node_arch=x64 node_sum=e03baed9ebdf74d98987bff133984d3546458ace517fe6669c6e995ff0c61a32
        uv_arch=x86_64 uv_sum=07fdb9ee2c47f75a690aa112499a47795d16f4d4c6003e1fb039d129a7f75f45
    fi
    local node_version=v26.15.1 uv_version=0.14.0 tex_version=v2026.12.04
    local tex_sum=c6b2be2473875aca88d46377b02747ec894e74622179c47c5211841be5be6e73

    echo "JobFinder setup. This downloads about 1 GB and can take 10 to 30 minutes."
    mkdir -p "$parts" "$(dirname "$log")"
    : > "$log"
    work="$(mktemp -d)"
    trap 'rm -rf "$work"' EXIT

    step "1 of 6: JobFinder files"
    if [ -z "$package" ]; then package="$work/setup.zip"; fetch "$url" "$package"; fi
    unzip -q "$package" -d "$work" || fail "the downloaded file could not be opened."
    local source="$work/JobFinder-Setup"
    [ -f "$source/local-ai/gui/desktop.py" ] || fail "the download is incomplete."
    # An update keeps the score keywords, which you may have edited.
    if [ -f "$target/local-ai/gui/keywords.txt" ]; then cp "$target/local-ai/gui/keywords.txt" "$source/local-ai/gui/keywords.txt"; fi
    mkdir -p "$target"
    ditto "$source" "$target" || fail "the files could not be copied to $target."
    if [ ! -f "$target/cv.md" ]; then first_cv=yes; cp "$target/local-ai/starter/starter-cv.md" "$target/cv.md"; fi
    [ -f "$target/portals.yml" ] || cp "$target/local-ai/starter/starter-search.yml" "$target/portals.yml"
    [ -f "$target/.env" ] || echo 'OLLAMA_BASE_URL=http://localhost:11434' > "$target/.env"
    echo "Copied to $target"

    step "2 of 6: Node.js"
    if [ "$("$parts/node/bin/node" --version 2>/dev/null)" != "$node_version" ]; then
        fetch "https://nodejs.org/dist/$node_version/node-$node_version-darwin-$node_arch.tar.gz" "$work/node.tar.gz" "$node_sum"
        rm -rf "$parts/node"; mkdir "$parts/node"
        tar -xzf "$work/node.tar.gz" -C "$parts/node" --strip-components 1
    fi
    export PATH="$parts/node/bin:$PATH"
    echo "Ready."

    step "3 of 6: Python and the window"
    if ! "$parts/venv/bin/python" -c 'import PySide6.QtWebEngineWidgets' 2>/dev/null; then
        fetch "https://github.com/astral-sh/uv/releases/download/$uv_version/uv-$uv_arch-apple-darwin.tar.gz" "$work/uv.tar.gz" "$uv_sum"
        tar -xzf "$work/uv.tar.gz" -C "$work"
        local uv="$work/uv-$uv_arch-apple-darwin/uv"
        export UV_PYTHON_INSTALL_DIR="$parts/python" UV_CACHE_DIR="$work/uv-cache"
        rm -rf "$parts/venv"
        "$uv" venv --quiet --managed-python --python 3.12 "$parts/venv" || fail "Python could not be installed. Check the internet connection and run this again."
        "$uv" pip install --quiet --python "$parts/venv/bin/python" 'PySide6==6.12.1' || fail "the window (PySide6) could not be installed. Check the internet connection and run this again."
    fi
    echo "Ready."

    step "4 of 6: Job search"
    (cd "$target" && npm ci --no-audit --no-fund --loglevel=error < /dev/null >> "$log" 2>&1) || fail "the job search parts could not be installed. Details are in $log"
    echo "Ready."

    step "5 of 6: Resume maker (LaTeX)"
    local tex_bin="$parts/TinyTeX/bin/universal-darwin"
    if [ ! -x "$tex_bin/lualatex" ]; then
        fetch "https://github.com/rstudio/tinytex-releases/releases/download/$tex_version/TinyTeX-darwin-$tex_version.tar.xz" "$work/tex.tar.xz" "$tex_sum"
        mkdir "$work/tex"
        tar -xf "$work/tex.tar.xz" -C "$work/tex"
        rm -rf "$parts/TinyTeX"
        mv "$(find "$work/tex" -maxdepth 1 -type d -iname '*tinytex*' | head -1)" "$parts/TinyTeX"
    fi
    export PATH="$tex_bin:$PATH"
    echo "Testing it. The first time can take a few minutes."
    mkdir "$work/test"
    { sed -e '/\\begin{document}/,$d' -e 's/{{[A-Z0-9_]*}}/Test/g' "$target/templates/custom-resume.tex"; printf '%s\n' '\begin{document}Test\end{document}'; } > "$work/test/test.tex"
    if (cd "$work/test" && lualatex -no-shell-escape -interaction=nonstopmode -halt-on-error test.tex < /dev/null >> "$log" 2>&1); then echo "Ready."
    else notes+=("The resume maker failed its test. Details are in $log"); fi

    step "6 of 6: Application"
    local apps=/Applications
    [ -w "$apps" ] || { apps="$HOME/Applications"; mkdir -p "$apps"; }
    [ -z "${JOBFINDER_FOLDER:-}" ] || apps="$target"
    local bundle="$apps/JobFinder.app"
    rm -rf "$bundle"
    mkdir -p "$bundle/Contents/MacOS" "$bundle/Contents/Resources"
    sips -s format icns "$target/local-ai/gui/jobfinder.ico" --out "$bundle/Contents/Resources/JobFinder.icns" >> "$log" 2>&1 || true
    cat > "$bundle/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>JobFinder</string>
<key>CFBundleIdentifier</key><string>io.github.magnanijeevesh.jobfinder</string>
<key>CFBundleExecutable</key><string>JobFinder</string>
<key>CFBundleIconFile</key><string>JobFinder</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
    { echo '#!/bin/bash'
      printf 'export PATH=%q:%q:"$PATH"\n' "$parts/node/bin" "$tex_bin"
      printf 'exec %q %q\n' "$parts/venv/bin/python" "$target/local-ai/gui/desktop.py"
    } > "$bundle/Contents/MacOS/JobFinder"
    chmod +x "$bundle/Contents/MacOS/JobFinder"
    echo "JobFinder is in $apps."

    printf '\nDone.\n'
    local note; for note in ${notes[@]+"${notes[@]}"}; do echo "- $note"; done
    echo "AI is optional: in JobFinder, choose Tools > AI Setup."
    if [ "$first_cv" = yes ]; then
        echo; echo "Next: replace the example text in $target/cv.md with your own CV and save it, then open JobFinder."
        [ -n "${JOBFINDER_FOLDER:-}" ] || open -e "$target/cv.md"
    elif [ -z "${JOBFINDER_FOLDER:-}" ]; then open "$bundle"; fi
}

main
