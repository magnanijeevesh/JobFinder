# JobFinder

Finds internships and jobs, scores them against your CV and makes a 2-page resume
for each one, on your own Mac or Windows PC. AI is optional. It never applies for you.

## Install with one line

**Mac** (macOS 14 or newer), in Terminal:

```
curl -fsSL https://github.com/magnanijeevesh/JobFinder/releases/latest/download/install.sh | bash
```

**Windows** 10 or 11 (64-bit), in PowerShell:

```
irm https://github.com/magnanijeevesh/JobFinder/releases/latest/download/install.ps1 | iex
```

Setup downloads 1 to 2 GB and can take up to 40 minutes. If Windows asks for permission,
choose Yes. Run the same line again to update; your CV, search settings, job list and
resumes are not touched.

It installs what is missing: Node.js, Python and LaTeX. On a Mac these go into
`~/Library/JobFinder`. AI is not installed; see [below](#optional-ai).

## First use

1. Notepad or TextEdit opens `cv.md` when setup ends. Replace the example with your own CV, keep
   the same headings and line style, and save.
2. Open JobFinder from the desktop (Mac: Applications) and press **Find jobs**.

The search is set up for optics and photonics in the US. For another field, edit the
job titles, places and companies in `portals.yml`, and the score keywords in
`local-ai/gui/keywords.txt`. Both are in the `JobFinder` folder in your user folder.

## What it does

**Find**
- **Find jobs** reads public internship lists and the companies in `portals.yml`.
- **Search everywhere** checks the public job boards of thousands of companies. It
  runs in the background for an hour or more.
- Internships, full-time jobs and postdocs are listed separately, with a keyword
  score and a note when a posting mentions visa or citizenship rules.

**Prepare**, only for the jobs you choose and only when you press the button
- **Resume** picks and orders the lines of your own CV for the job and makes a PDF of
  at most 2 pages. With an online AI, it can also word the lines for the job.
- **Cover letter** makes the PDF from your text, or from a draft an AI writes and you edit.
- **Questions** (needs AI) is a chat for application forms. Paste a question such as "Why do you
  want to work here?" and get a draft answer, then ask for changes.
- PDFs are named after you, the position, the company and its position number, for
  example `Your_Name_Resume_Laser-Intern_Company_904.pdf`.

**Track**
- **Apply on job page** opens the posting in your browser. You apply yourself.
- **Upload my own** uses a resume or cover letter PDF you made elsewhere for that job. The app
  renames its copy and saves it like the ones it makes.
- **I applied** saves the posting, both PDFs, and the text of your resume, cover letter
  and answers (Markdown) in one folder for that job.
- Set the status as you hear back: Responded, Assessment, Interview, Offer or Rejected.
  Each change is dated. Rejected jobs move to **Deleted**; their files are kept.

## Optional AI

Finding jobs, scores, resumes, PDFs and tracking work without it. AI adds cover letter
drafts, answers, better worded resumes and **AI: check fit**, which compares postings with
your CV. Open **Tools > AI Setup (Optional)** and choose one:

| Choice | Cost | Good to know |
|---|---|---|
| **Claude, ChatGPT or Gemini** with an API key | Paid by use; Gemini has a free tier | Best writing. A chat subscription does not include an API key |
| **Chat website** by copy and paste | Your normal account, also a free one | JobFinder prepares the request, you paste the reply back |
| **On this computer** with [Ollama](https://ollama.com/download) | Free | Private, but slow without a graphics card, and small models write weaker letters |

Online, your CV and the posting are sent to the service you chose, only when you ask for a
text. Your address, phone and email are left out. Google may use what is sent on its free
tier to improve its products. Your key is stored in your user profile on your computer,
not in the JobFinder folder.

Every AI text is checked against your CV. Numbers, skills, names and stronger claims that
are not there are sent back for correction, removed or marked. The check does not catch
everything, so read every draft before you send it. Questions about visa, pay or personal
details are left to you.

Without an online AI, your CV and job list stay on your computer. The internet is used to
find and read postings and to download the parts listed above.

## Credits

JobFinder is built on [career-ops](https://github.com/career-ops-hq/career-ops) and
includes its code under the [MIT license](../LICENSE).
