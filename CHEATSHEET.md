# Cheat sheet: open, create and edit client sites

Copy-paste prompts for a new Claude Code session on **e-103/business-website-creator**,
plus terminal commands for your laptop.

---

## 1. Create a new client
```
/new-client https://their-website.com
```
If they have no website, paste their Instagram, Facebook or Google Maps link instead.
It asks a few questions, builds the site, tests it, pushes it, and writes the pitch files.

---

## 2. Open an existing project

**YUM-YUM** (repo root, `main` branch):
```
Work on the YUM-YUM site. It's the repo root on branch main (not a clients/ folder).
Read TO-CONFIRM.md, SALES-NOTES.md and PITCH-SCRIPT.md first. Follow CLAUDE.md and run
`npm run check` after every change.
I want to: [your change]
```

**El Ronco Servi-Car** (`clients/el-ronco-servicar`, branch `claude/charming-sagan-5d4yaf`):
```
Work on the El Ronco Servi-Car site in clients/el-ronco-servicar/.
First run: git fetch origin claude/charming-sagan-5d4yaf && git checkout claude/charming-sagan-5d4yaf
Read its TO-CONFIRM.md, SALES-NOTES.md and PITCH-SCRIPT.md. Follow CLAUDE.md and run
`npm run check` inside the client folder after every change.
I want to: [your change]
```

**Any future client:** same as El Ronco, with its folder name. If it was merged into
`main`, leave out the branch line.

---

## 3. Common edit prompts
Add one of these after "I want to:":

| You want to… | Say |
|---|---|
| Change prices or menu items | "update these prices: …" (or have the owner do it in /admin/) |
| Owner gave answers | "the owner confirmed: hours are …, phone is …; update TO-CONFIRM.md too" |
| Add photos | "add these photos to the menu: [links]" |
| New page section | "add a catering request section" |
| Rewrite the pitch | "rewrite PITCH-SCRIPT.md for a phone call with the manager" |
| Make it permanent | "open a pull request to merge this branch into main" |
| Check if it's live | "check the latest Deploy site run in GitHub Actions" |

---

## 4. Live links

| Project | Website | Admin / kitchen |
|---|---|---|
| YUM-YUM | https://yumyumrgv.pages.dev | https://yumyumrgv.pages.dev/admin/ |
| El Ronco | https://el-ronco-servicar.pages.dev | https://el-ronco-servicar.pages.dev/admin/ |

**Deploying:**
- **Client folders** deploy automatically when pushed.
- **YUM-YUM** doesn't. Open the repo's **Actions** tab, choose **Deploy site → Run workflow**,
  and enter `.` as the folder.

---

## 5. On your laptop (terminal)

**Get the code (first time only):**
```bash
git clone https://github.com/e-103/business-website-creator.git
cd business-website-creator
npm install
```

**Open El Ronco:**
```bash
git fetch origin claude/charming-sagan-5d4yaf
git checkout claude/charming-sagan-5d4yaf
cd clients/el-ronco-servicar
npm install
```

**Open YUM-YUM** (from the repo root):
```bash
git checkout main
git pull
```

**Run a site locally** (inside the project folder):
```bash
npm run check       # build + tests
npm run db:local    # set up the local database (first time)
npm run dev         # open http://localhost:8788
```

**Start Claude Code in that folder:**
```bash
claude
```
Then type your prompt or `/new-client <link>`.

**Save and put online:**
```bash
git add -A
git commit -m "Describe the change"
git push
```
