# JobFinder

Finds internships and jobs, scores them against your CV and makes a 2-page resume
for each one, on your own Windows PC with a local AI. It never applies for you.

## Install with one line

**Windows** 10 or 11 (64-bit), in PowerShell:

```
irm https://github.com/magnanijeevesh/JobFinder/releases/latest/download/install.ps1 | iex
```

Setup downloads about 6 GB and can take up to an hour. If Windows asks for
permission, choose Yes. Run the same line again to update; your CV, search settings,
job list and resumes are not touched. There is no Mac version yet.

It installs what is missing: Node.js, Python, MiKTeX (LaTeX) and Ollama with the
`qwen3.5:4b` model. Allow about 12 GB of disk space. The local AI needs 12 GB of
memory and is skipped on smaller PCs; everything else still works.

## First use

1. Notepad opens `cv.md` when setup ends. Replace the example with your own CV, keep
   the same headings and line style, and save.
2. Open JobFinder from the desktop and press **Find jobs**.

The search is set up for optics and photonics in the US. For another field, edit the
job titles, places and companies in `portals.yml`, and the score keywords in
`local-ai/gui/keywords.txt`. Both are in the `JobFinder` folder in your user folder.

## What it does

- **Find jobs** reads public internship lists and the companies in `portals.yml`.
- **Search everywhere** checks the public job boards of thousands of companies.
- **AI: check fit** asks the local AI how well each posting matches your CV.
- **Tailor resume** picks and orders the lines of your own CV for the job and makes a
  PDF. It adds no claims that are not in `cv.md`.
- **Apply on job page** opens the posting in your browser. You apply yourself, and
  **I applied** then files the description and the resume.

Your CV and job list stay on your PC. The internet is used to find and read postings
and to download the parts listed above.

## Credits

JobFinder is built on [career-ops](https://github.com/career-ops-hq/career-ops) and
includes its code under the [MIT license](../LICENSE).
