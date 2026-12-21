# Survey Studio

A survey builder for research data collection: as quick as Google Forms to build with, with the parts of Qualtrics that studies actually need. Logic, randomized conditions, piping, panel IDs, clean exports with a codebook.

It is a static web app. Run it on your laptop, host it free on GitHub Pages, and keep responses either in the browser (zero setup) or in your own free Supabase database (to collect from anyone with a link).

## What it does

**Building**
- 15 question types: multiple choice, checkboxes, dropdown, rank order, rating scale (numbered bubbles or stars), matrix / Likert table, slider, Net Promoter Score, short text, paragraph, number, date, consent, constant sum, and text blocks for instructions or vignettes
- Images and videos in any text: a video file (.mp4, .webm), or a YouTube, Vimeo or Google Drive link
- Video questions: an ordinary video, or a magic window into 140°, 180° or 360° footage that respondents look around in (drag, arrow keys, or moving the phone). They can be required to watch to the end, and the data records seconds played, whether it reached the end, and where people looked each second
- Videos on the respondent's own VR headset: the survey shows a short code (random, or a simple word such as “test”), respondents type it into the headset page in their headset's browser and watch the video there in VR (180° or 360°, in 3D if the video has a depth layer), and the survey goes on when it has ended
- Blocks and pages: all questions of a block on one page, one per page, or split wherever you add a page break (page breaks stay put when questions are shuffled)
- Forced response or optional for a whole block at once; new questions follow the block, and single questions can still differ
- Likert presets in English and German (agreement, frequency, satisfaction, importance, likelihood, quality)
- Option lists you can paste into: paste ten lines, get ten options. Enter adds a row, Backspace on an empty row removes it
- Every option has an export code, every question a variable name, so the data file is analysis-ready
- Undo / redo, autosave, duplicate questions and blocks, drag to reorder
- Text size and text colour for respondent pages, besides the accent colour, with a live sample and a warning when a colour is hard to read
- An outline at the left of the builder: blocks in survey order (randomizer branches side by side) and their questions, marking where you are; click to jump. Fold any block to a one-line summary, or fold them all, to move around long surveys (remembered per survey in your browser)
- A survey checker that catches broken logic, duplicate variable names and other problems before you publish

**Logic and randomization**
- Display logic on questions and blocks (all / any conditions, on answers, URL parameters or assigned conditions)
- Skip logic after each block: jump forward or end the survey with a status like `screened_out`, an optional message and an optional redirect
- Consent questions that end the survey when declined (status `declined_consent`)
- A flowchart of the survey (Flow tab), like Qualtrics' survey flow: drag blocks into sequence, or onto each other to randomize between them. Download it as a PNG image for a paper, preregistration or ethics application
- Randomizers with named branches: each respondent gets one branch (or several, in random order), optionally balanced so groups stay even. A branch can hold several blocks in a row, or none (a control group), and everyone continues with the same steps afterwards
- Shuffle option order (keeping "Other" and "None of these" last), statement order and question order
- Piping: `{{age}}`, `{{condition}}`, `{{PROLIFIC_PID}}`, `{{response_id}}` in question text, messages and redirect links

**Collecting**
- Publishing takes a snapshot: you can keep editing a live survey, respondents only see changes when you publish again
- URL parameters (Prolific, MTurk/CloudResearch, panel IDs) stored with each response, optionally required
- Prolific: participant IDs recorded, and people sent back to Prolific with a completion code per ending (finished, declined consent, screened out), which Prolific can use to approve and pay automatically; the codes stay out of the survey
- Redirect after completion to any other link
- Open/close, response limit, automatic close date, one response per browser, resume unfinished answers
- Respondent pages in English or German, mobile-friendly, built for keyboard and screen-reader use
- Preview in its own window, at desktop or phone width, with the survey's outline next to it: start at any block or question, choose which branch you get, and skip required questions. Test responses are kept separately and flagged

**Results**
- Per-question summaries: counts and percentages, mean / median / SD, NPS, matrix heat tables, average rank
- How many respondents got each branch of a randomizer, and every summary filtered to one branch
- Response table and single-response view
- CSV with numeric codes or labels, plus a CSV variant for Excel with German settings (semicolon, decimal comma)
- Codebook (CSV and Markdown), SPSS label syntax, raw JSON, survey definition as JSON
- Time per block for spotting speeders

## Quick start

You need [Node.js](https://nodejs.org) 20 or newer.

```bash
npm install
npm run dev
```

Open the address it prints (usually http://localhost:5173). Pick a template and start building. With no further setup, surveys and responses are stored in your browser ("Browser storage" in the top right).

## Two ways to store data

| | Browser storage (default) | Supabase |
|---|---|---|
| Setup | none | about 10 minutes, free |
| Survey link works | on the same browser and device | for anyone |
| Good for | building, previewing, collecting on one tablet in a lab or at an event | real studies |
| Builder access | anyone who opens the site on that browser | only you, after signing in |

### Collect responses from anyone (Supabase)

1. Create a free account at [supabase.com](https://supabase.com) and a new project. For data from people in the EU, choose an EU region such as **Frankfurt (eu-central-1)**. Keep the other default settings.
2. In the project, open **SQL Editor**, create a new query, paste the whole of [`supabase/schema.sql`](supabase/schema.sql) and select **Run**. Run it again after updating Survey Studio; it only adds what's missing.
3. Open **Authentication → Users → Add user → Create new user**. Enter your email and a password, tick **Auto Confirm User**, and create it. This first account becomes the admin.
4. Open **Project Settings → API Keys** (or the **Connect** button) and copy the **Project URL** and the **anon / publishable** key. Never use the *secret* or *service_role* key.
5. Put those two values into [`public/config.js`](public/config.js), or, for GitHub Pages, add them as repository variables `SUPABASE_URL` and `SUPABASE_ANON_KEY` under **Settings → Secrets and variables → Actions → Variables**.
6. Open Survey Studio and sign in with the account from step 3.

### Letting other people sign up

Each account gets its own surveys and responses; nobody can see anyone else's. As an admin, choose **Invite people** on the dashboard and pick who can create an account:

- **People with the invite link** – share the link; make a new one at any time to stop the old one working.
- **Anyone who opens Survey Studio** – no link needed.
- **Nobody** – new accounts only through the Supabase dashboard.

For sign-ups to work, two Supabase settings under **Authentication → Sign In / Providers** need changing once: turn **on** "Allow new users to sign up", and turn **off** "Confirm email". Supabase's built-in email service only delivers to members of your own Supabase organisation (and 2 emails an hour), so confirmation emails wouldn't reach other people. The invite link is what keeps strangers out; the database checks it on every new account. To turn on email confirmation and password-reset emails later, connect your own email service under **Authentication → Emails → SMTP Settings**.

To make someone else an admin, run `insert into public.owners (email) values ('their@email.org');` in the SQL Editor.

The anon key is meant to be public. Respondents can't read any table: they can only load a *published* survey and submit a response while it's open, through two database functions. Each owner only ever sees their own surveys and responses (row-level security). Collaborator links work the same way: two more functions load a survey's working copy, and save it for edit links, only for someone who has the link's 32-character key; they never return responses. Surveys created in browser storage stay there; to move one, download it as JSON on the dashboard and import it after connecting Supabase.

On Supabase's free plan, projects that see no activity for a week are paused. Restore them from the Supabase dashboard; no data is lost.

## Put it online with GitHub Pages

1. In the repository, open **Settings → Pages** and set **Source** to **GitHub Actions**.
2. Push to `main`. The workflow in [`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) runs the tests, builds and publishes the site to `https://<your-user>.github.io/<repo>/`.

If your personal GitHub Pages site has its own domain, the project appears under it automatically. This copy runs at [ranranli.net/survey-studio](https://ranranli.net/survey-studio/).

GitHub Pages needs a **public** repository on the free plan. If you want to keep the repository private, either upgrade to GitHub Pro, or deploy the same build to Netlify, Vercel or Cloudflare Pages (all free for private repositories): build command `npm run build`, output folder `dist`, and the two `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` environment variables.

## Using it

**Survey links.** Respondents get `https://…/survey-studio/?s=<survey id>`. Add URL parameters you declared in the Flow tab, e.g. `&PROLIFIC_PID=…`. The Share tab gives you a QR code and an embed snippet.

**Prolific.** In the Share tab, *Prolific → Set up for Prolific* records `PROLIFIC_PID`, `STUDY_ID` and `SESSION_ID` with each response (publish afterwards). Then:

1. Copy the *Study link* into Prolific (*Data collection*: paste it as the study URL and choose *I'll use URL parameters*).
2. In Prolific's *Completion paths*, copy each code (or its whole completion link) into the ending it belongs to: *Finished the survey*, *Declined consent* (if a consent question ends the survey when declined) and each skip-logic ending tag such as `screened_out`, then *Save codes*. For automatic payment, give the finishing code the action that approves submissions; to check data first, hold for review.
3. Preview the survey to the end: the last page shows the Prolific link that ending uses.

When someone who came from Prolific reaches an ending with a code, they're sent to `https://app.prolific.com/submissions/complete?cc=<code>` straight after their response is saved. The codes are kept apart from the survey (only you can see them; they apply without publishing), so participants can't find them in it: their browser only gets the link for their ending once the response is stored. People who open the survey without a Prolific ID see the end message instead. With Supabase this needs the latest `supabase/schema.sql`.

**Sharing the survey with colleagues.** In the Share tab, *Share with collaborators* makes links that open the survey in the builder, no account needed: a *view-only* link (look around and preview) or an *edit* link (also change questions, blocks and settings; the changes are saved to your survey). People with these links never see responses, can't publish, and can't share further; their previews don't keep test answers. Anyone who has a link has its access, so send it only to people you trust. *Turn off* stops a link at once; a new link is always a different one. This needs the Supabase database (run the latest `supabase/schema.sql` once after updating).

**The bin.** *Move to bin* on the dashboard doesn't delete a survey straight away: it goes to the *Bin* below your surveys for 30 days, with its responses and links, and *Restore* brings it back as it was. While it's there, its respondent link and collaborator links don't work. After 30 days, or with *Delete for good*, the survey and its responses are gone for good. (Needs the latest `supabase/schema.sql`.)

**Two people editing.** Every save says which stored version it builds on. If someone else saved in between (a collaborator, or you in another window), nothing is overwritten: the builder says your latest changes aren't saved and lets you load the latest version or keep yours.

**Logic order.** Display logic and skip rules can only look at questions that come earlier. Skip rules only jump forward, so a survey can't loop. If a respondent goes back and changes an answer, answers on pages that no longer apply are discarded on submit.

**Flow and randomizers.** The Flow tab shows the survey as a flowchart. Drag a block between two steps to put it there, or onto another block to randomize between the two: they become two branches of a randomizer, and each respondent gets one. Drag more blocks into a branch (they run in sequence) or into "New branch". Each branch has a name, which is what's saved in the randomizer's field (e.g. `condition` = `Vignette`), so later questions can depend on it: give a question display logic "condition is not Vignette" to skip it for that group, and use "Use this logic on other questions" to copy that to many questions at once. "Keep group sizes even" gives each new respondent the branch with the fewest submitted responses so far. The *Three-condition video experiment* template is a ready-made example.

**Preview.** Preview opens in its own window, so you can keep it next to the builder. Pick where to start (or use "Preview from this block" in a block's menu) and which branch to get. Starting at a block shows it as if the respondent had just arrived, without earlier answers. "Skip required questions" lets you click through; answers you do give are still checked. When you edit the survey, the preview offers to restart with the changes. The outline at the left follows you through the survey: the block on screen is filled in and its questions on the current page are highlighted, blocks you've seen are shaded, blocks the run passed over (display or skip logic) say *skipped*, and each randomizer shows the branch this run got, with the others dimmed. Click a block or a question to start the preview there, keeping this run's branches (a block in another branch gets that branch). Hide it with the button in its corner; on narrow windows it opens from the *Outline* button.

**Video questions (magic window).** Add a *Video* question (under Research), then choose *Upload a video…* to pick the file on your computer, or paste the video's link. *Shown as: Magic window* lets respondents look around in wrap-around footage: set how far the picture reaches around them (140°, 180° for VR180, 360°) and how much is visible at once. *Look-around area* keeps people to the central part of a picture, so conditions can match: a 180° video limited to 140° turns exactly as far as a 140° one. *Fill the window while it plays* (on for new video questions) enlarges the player to the whole browser window when the video starts; when it ends, it goes back to its place on the page, where respondents continue (Esc or *Exit full screen* makes it smaller earlier). With *Required* on, Next appears once the video has ended. If a video can't play on someone's device, they can continue and the reason is saved (`<name>_error`), so nobody gets stuck. Exports get `<name>_sec` (seconds played), `<name>_end` (watched to the end) and, for magic windows, `<name>_look`: one `[yaw, pitch]` per second of the video, in degrees from straight ahead (yaw > 0 right, pitch > 0 up). Mention the viewing data in your consent text.

**Videos on a VR headset.** For studies where people watch at home on their own headset (Meta Quest, Pico and other headsets whose browser shows WebXR), set *Where respondents watch it* to *On the respondent's VR headset*. The survey then shows three steps instead of a player: put on the headset, open the headset page (the short address in `headsetAddress` in [`public/config.js`](public/config.js), e.g. `ranranli.net/vr`, which must forward to `…/survey-studio/?vr`; empty shows the app's own address), and type the code shown. The code is random, one per respondent, unless the video has a *Code to type in the headset*: a simple word (“test”, “session”), the same for everyone. The headset still plays the right respondent's video: it remembers the run it joined, and if several people are waiting with the same word at that moment, it asks which number the respondent's survey page shows below the code. Respondents see the word, so don't let it hint at their condition; since the survey already knows which video each respondent gets, the branches of a randomizer can share one word. The headset page first checks the browser (VR, WebGL 2, the video's size, battery) and names the headset. *Enter VR* then starts a short guided start, the same for everyone, as a lab assistant would run it: a panel and a recorded voice ask respondents to sit down (where the headset knows where the floor is), to look straight ahead (the picture is placed in that direction) and, until it has worked once, to nod if they can hear the voice (the panel doesn't say so, so only someone who hears it can; the controller's trigger also counts). After a short countdown the video plays once without controls. At the end, a message in VR and the voice ask respondents to continue on the computer; for a video marked *This video tests the headset*, to go back to the computer and answer some questions first, because the survey will guide them to the immersive scenario later. While it plays, it pauses when the headset is taken off, VR is left, or the headset lies perfectly still (nobody is wearing it; the video then goes back to where it was put down), and looking away from the picture for 5 seconds brings up an arrow back to it. The survey page follows along as a checklist (headset connected, and which one; video loaded; each step of the set-up; playing 0:42 of 1:30, or why it's paused) and lets respondents continue at the end; a random code is typed once, and later headset videos in the same survey appear on the headset by themselves, while a video with a code word waits until that word is typed (give each headset video its own page; the survey checker warns otherwise). Going back to a video already watched leaves its answer as it is. If the headset doesn't work, respondents can continue without the video after three minutes and that is recorded. Besides `_sec`, `_end`, `_look` and `_error`, exports get `_vr_code` (the code word or random code shown), `_vr_device` (the headset browser's user agent), `_vr_capable`, `_vr_depth`, `_vr_time` (seconds in VR while it played), `_vr_exits`, `_vr_attempts` (more than 1 if the headset page was reloaded, which starts the video again; times and counts add up), `_vr_travel` and `_vr_offset` (head movement in metres), `_vr_started` and `_vr_ended`, and from the guided start and the watch kept while it played: `_vr_model`, `_vr_seat`, `_vr_facing`, `_vr_sound`, `_vr_guide_time`, `_vr_height` and `_vr_standing` (eye height above the floor, seconds standing), `_vr_fps`, `_vr_fps_rate`, `_vr_stutter` and `_vr_stall` (how smoothly it played), `_vr_held` and `_vr_still` (seconds paused, and of these lying still), `_vr_outside` and `_vr_cues` (looking away, arrows shown), `_vr_in_picture`, and a verdict, `_vr_qc` (`ok` or `check`) with `_vr_flags`. It says `check` when the video wasn't watched to the end, the head pointed at the picture in less than 75 % of the seconds, more than 10 % of the seconds stuttered, or the headset lay still; `stood-up`, `left-vr` and `no-sound-check` are listed but don't make it `check` (`QC_RULES` in `src/lib/xr/experimenter.ts`; preregister the rules you use). A video folder made with a depth layer (below) plays in 3D: each eye sees the picture from its own position, and moving the head shows parallax; turn *3D from the video's depth layer* off to show it flat. Headset videos need the latest `supabase/schema.sql`. To check a video in a headset without a survey, open `…/survey-studio/?vr#v=<video link, URL-encoded>&span=180&depth=1` there (add `&near=1&far=4` to try other depth scales, `&test=1` to end like a headset test); on a computer the same link shows a preview you can drag.

**Videos uploaded from the builder.** *Upload a video…* in a video question encrypts the file in your browser (into a video folder, as below) and stores it in your Supabase project, in the public bucket `survey-videos`; the video link is filled in for you, key included. Only you can add, list or delete your uploads; respondents' browsers download the sealed files and open them with the key from the survey's link, so nobody needs a password. The upload carries on while you keep working (another question, another tab of the survey); keep the browser tab open until it's done. *Uploaded videos* lists your uploads with the surveys that show them: *Use here* puts one into another question, and an upload no survey shows any more can be deleted (it can't be reused, because its key was only in a survey's link). Uploading needs the latest `supabase/schema.sql` (run it again in the SQL Editor); if the bucket can't be made there, create it under **Storage → New bucket** (name `survey-videos`, public) and run the file again. Without Supabase, uploaded videos stay in that browser and play only there.

Mind the plan's limits: Supabase's free plan includes 1 GB of file storage and 5 GB of downloads (egress) a month, plus 5 GB served from its cache, and every respondent downloads the whole video. A 35 MB video shown to 200 people is about 7 GB, so for bigger studies or larger files, use a paid plan or put sealed video folders on your own web space (below). Free projects are also paused after a week without activity, so open the builder before data collection starts. See [Supabase's pricing](https://supabase.com/pricing).

**Where to put videos.** Any https link to an .mp4 or .webm file works; for a magic window the file must come from your own site or one that allows it (CORS). To keep stimuli private on a public website, encrypt them into a *video folder*:

```bash
node scripts/seal-video.mjs clip.mp4 out/clip --view wrap --span 180 --fov 90 --title "Captured, bystander"
```

For a VR headset video in 3D, put the picture on top and its depth map below it in one video (8-bit grey, white = near, e.g. from [Video Depth Anything](https://github.com/DepthAnything/Video-Depth-Anything)), and tell the folder how many rows the depth takes and the distances in metres that white and black stand for:

```bash
node scripts/seal-video.mjs clip-rgbd.mp4 out/clip-depth --view wrap --span 180 --depth-rows 1024 --near 1.3 --far 3.3
```

Upload the folder and use `https://…/clip/video.json#k=<key>` (the key is printed) as the video link. Participants' browsers open it without a password; someone browsing the website only finds sealed files. The key is part of the survey, so data exports and the survey definition in Results leave it out; the survey backup on the dashboard keeps it. Encrypted videos load completely before they play (they start loading when the participant begins the survey), so keep them reasonably small: about 2048 × 2048 px and H.264 suits most phones.

**Images and videos.** In a question or text block, use the ▶ button below the text, or type `![description](https://…)`. Video files play in the browser's own player. YouTube videos play from youtube-nocookie.com and Vimeo with "do not track", but they still load from those sites; for strict data protection, put the video file on your own web space.

**Statuses.** Every response records how it ended: `complete`, `declined_consent`, or the status you gave a skip rule (`screened_out`, `failed_attention`, …). Filter by it in Results, or use the `status` column in the export.

**Exports.** Choose numeric codes for R, SPSS, Stata or Python. Checkbox questions become one 0/1 column per option (`devices_1`, `devices_2`, …; a negative code like -99 becomes `devices_m99`), matrix questions one column per statement (`att_1`, …), rank questions one position column per item. A checkbox question that was shown but left empty exports as 0s; empty cells mean the question wasn't shown or wasn't answered. `submitted_at` is the server's time. The codebook documents every column.

**Answers that no longer apply.** Logic, piping and navigation only use answers that still apply on the respondent's path. If someone types an age, then changes an earlier answer so the age question disappears, that age neither triggers skip rules nor gets stored. Someone who declines consent leaves only that decision in the data.

## Known limitations

Worth knowing before you run a real study:

- **Completion codes.** Codes saved under *Share → Prolific* are only given out after a response is stored, but anyone with the survey link can store a response, even an empty one made by hand. With automatic approval, check your data (attention checks, durations, empty responses) and report or reject in Prolific where needed. Redirect links typed into Settings or skip logic are part of the published survey and visible to anyone who looks (the survey checker warns about Prolific codes there).
- **Headset codes.** A headset joins with the 5-character code alone, so someone who guessed a code in use (one of about 10 million) could send false reports for it. With a code word it's easier: anyone who types it while a respondent waits can join that run (and see its video), and could pick another's number. That needs the address and good timing, but check `_vr_device`, `_vr_time` and `_look` for headset videos.
- **No bot protection or rate limiting.** Anyone with the link can submit, as often as they like, and could forge values. Screen your data (attention checks, durations, duplicate participant IDs).
- **Balanced assignment counts submitted responses.** When many people start at the same moment, groups can drift apart until those responses arrive. For a large burst of simultaneous participants, plain random assignment may balance as well.
- **Randomizer branches.** Assignments are recorded by branch name, so don't rename branches during data collection (conditions in your logic follow a rename, but responses already collected keep the old name). A skip rule that jumps to a block inside a randomizer goes to the branch the respondent got. Blocks inside a randomizer shouldn't have display logic of their own (the survey checker warns).
- **Editing a live survey.** Deleting options or changing a question's type after responses arrive can make earlier answers export as empty. Download your data before big edits. People who resume a survey after you publish changes start again, with a new random assignment.
- **Shuffled blocks.** In a block with shuffled questions, keep follow-up questions in the next block (the checker warns when a shuffled block contains its own follow-ups).

## Privacy and data protection

- No tracking, analytics or third-party requests. Fonts are bundled with the app. The exception is what you add yourself: an image or video from another site, or a YouTube, Vimeo or Google Drive video, loads from there when respondents see it.
- Responses contain what respondents enter, URL parameters you declare, timing, and the browser's user-agent string. The app doesn't store IP addresses with responses (Supabase, like any host, keeps short-lived request logs).
- Videos you upload are encrypted in your browser before they're sent, so Supabase only stores sealed files; the key is in the survey's video link.
- Headset videos record the headset browser's user-agent string and how the head moved while the video played (directions each second, distances in metres, eye height above the floor), the response to the sound check, how smoothly the video played and the headset's battery level, not where the respondent is. The voice in the headset is a fixed recording (`scripts/make-voice.sh`); nothing respondents do is sent anywhere else. Pairings, with their reports, are deleted after a day; the response keeps what it needs.
- With Supabase you are the controller of the data and Supabase is your processor. Choose an EU region and see Supabase's data processing agreement if you need one for your ethics application.
- Describe in your consent text what you collect and why.

## Development

```bash
npm run dev        # local development server
npm test           # unit tests (logic engine, exports, statistics)
npm run typecheck  # TypeScript
npm run build      # production build in dist/
```

```
src/
  lib/            survey model and logic, no UI
    types.ts        the Survey / Question / Response data model
    engine.ts       randomization, display & skip logic, validation, piping, clean-up
    flow.ts         the survey as a flow: sequence, randomizers, branches (all structural edits)
    export.ts       CSV, codebook, SPSS syntax
    stats.ts        result summaries
    lint.ts         the pre-publish survey checker
    templates.ts    starter surveys
    backend/        browser storage and Supabase implementations
    headset.ts      pairing a survey with a VR headset (codes, states, answers)
    xr/             the headset player: WebXR session, the dome it draws on, and the virtual experimenter (guided start, checks, verdict)
  components/     QuestionView (how respondents see a question), UI kit
  pages/          Dashboard, Workspace (Build / Flow / Settings / Share / Results), Respond, PreviewWindow, Headset (?vr)
supabase/schema.sql   database tables, security rules and functions
public/config.js      runtime Supabase settings and the headset address
```

A survey is plain JSON (see `src/lib/types.ts`), so you can download, version and re-import survey definitions.

## Ideas for later

File uploads, quotas, multi-language surveys (the same survey in two languages), email invitations and reminders, response editing, and a minimum viewing time before respondents can continue (for videos).
