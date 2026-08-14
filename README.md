# JECRC FRENZY

A survey board game for college events, in the style of Family Feud.

- **8 hidden answers** per question, flipped one at a time on the projector
- **Two modes**, chosen on the control panel:
  - **Audience** — the anchor spins and the app picks one random person from the whole hall; everyone keeps their own score
  - **Solo** — one team (Team A) whose members you type in; one score for the team
- **One guess per person**, then spin again
- A round ends **two ways** — all 8 answers found, or **three strikes**. Either way the projector shows *Thank you for playing*, and the control panel offers a one-click **Next round**
- **Running board total**, and a **black screen** to end the show on
- **The tech team owns all the content** — nothing is pre-written

---

## The three screens

| URL | Who sees it | What it does |
|---|---|---|
| `/admin` | Tech team, before the event | Upload questions and the audience name list |
| `/board` | The whole hall, on the projector | The clean game board. Speakers plug in here |
| `/control` | Tech team only, on the laptop | Spin, reveal, strike, score, change rounds |

Both windows sync instantly on the same laptop. No internet, no login, no server.

---

## Run it on your laptop

```bash
npm install
npm run dev
```

Open <http://localhost:3000>.

## Event-day setup (5 minutes)

1. Plug the laptop into the projector and set Windows to **Extend** displays (`Win`+`P` → Extend).
2. Open **two browser windows**.
3. Window 1 → `/board`. Drag it onto the projector screen, click **TAP TO START** (this turns the sound on — it will not work without that one click), then press **F** for fullscreen.
4. Window 2 → `/control`. Keep it on the laptop screen. Drive the whole game from here.

> **Turn off notifications** before you start. `Win`+`A` → Focus assist. Nothing kills a game show like a WhatsApp popup on the projector.

---

## How to run the game

1. In **Control**, hit **SPIN**. The board shuffles names and lands on one person.
2. That person shouts one guess.
3. **Right?** Click the matching answer in Control. It flips on the board, dings, and the points go to that person's score.
4. **Wrong?** Hit **X STRIKE**. Buzzer plays, a red X appears.
5. Hit **SPIN** again for the next person. Repeat.
6. The round ends by itself, either way:
   - **All 8 answers found** — applause, the full board stays up for ~3 seconds, then *Thank you for playing*
   - **Three strikes** — buzzer, then *Thank you for playing*
7. On the control panel, hit the big **NEXT ROUND** button. Strikes, the board and the played-list all reset automatically.
8. After the last round, hit **Black screen**. The projector goes to plain black and stays
   there until somebody presses `Esc` on either window.

> Ended the round by mistake? **Back to the question** puts you straight back where you were and clears the strikes. Nothing is lost.

### Keyboard shortcuts

These work in **both** the Control and Board windows — whichever one you last clicked into.

| Key | Action |
|---|---|
| `1`–`8` | Reveal that answer |
| `X` | Add a strike (buzzer) |
| `Z` | Undo strike |
| `Space` | Spin for a random person |
| `←` `→` | Previous / next question |
| `R` | Reveal all answers |
| `B` | Black out the projector |
| `Esc` | Leave the black screen |
| `F` | Fullscreen (Board window only) |

Shortcuts are ignored while you are typing in a text box.

> A key only reaches the window that has **focus**. If a shortcut seems dead, click once on the window you want to drive first.

---

## Getting your questions in

Three ways, all on `/admin`. Use whichever is fastest for you.

### 1. Type them in
Use the form. Question text, round, then 8 answers with points. Answers are automatically sorted highest-points-first when you save, the way a real survey board reads.

Once they are in the list, the **↑ / ↓ buttons** on the left of each row set the order questions are played in. Push a question past the end of its round and it crosses into the next round, so anything can reach anywhere — the arrows only go dead at the very top and bottom of the whole list.

### 2. Paste a block

```
ROUND 1
Q: Your first question here
First answer | 32
Second answer | 24
Third answer | 15
Fourth answer | 11
Fifth answer | 8
Sixth answer | 5
Seventh answer | 3
Eighth answer | 2
---
Q: Your second question here
...
```

- `ROUND n` on its own line switches rounds
- `Q:` is optional
- The separator can be `|`, a comma, or a tab
- `---` or a blank line starts the next question

### 3. Upload a file

Two CSV shapes work. Templates are in [`templates/`](./templates).

**Long** — one row per answer, easiest in Excel:
```csv
round,question,answer,points
1,"Your question here","First answer",32
1,"Your question here","Second answer",24
```

**Wide** — one row per question:
```csv
round,question,a1,p1,a2,p2,a3,p3,a4,p4,a5,p5,a6,p6,a7,p7,a8,p8
1,"Your question here","First answer",32,"Second answer",24,...
```

### The audience list

On the **Audience** tab, one person per line. The detail after the comma is optional and shows under their name on the projector.

```
Aayush Sharma, CSE-B
Priya Meena, ECE-A
Rohan Gupta, Hostel Block 3
```

---

## ⚠️ Back up your work

Everything is stored **in that browser, on that laptop**. Not in the cloud.

- Before the event: **Settings → Export everything (.json)** and keep the file safe
- Use the **same laptop and the same browser** on the day
- Do not "clear browsing data" between setup and the event
- If anything goes wrong, **Settings → Import a backup** restores it in one click

---

## Deploy to Vercel

```bash
npm install -g vercel
vercel login
vercel --prod
```

Or push to GitHub and import the repo at [vercel.com/new](https://vercel.com/new) — it detects Next.js automatically and needs no configuration.

Deploying is optional. The game runs perfectly from `npm run dev` on the laptop, which is actually the safer choice if the college wifi is unreliable.

---

## Notes

- No external fonts, images, or API calls. Once the page loads, it works fully offline.
- All sounds (ding, buzzer, applause) are generated in the browser with the Web Audio API — no audio files, no copyright issues.
- Built with Next.js and plain CSS. No UI framework, no state library, three dependencies total.
