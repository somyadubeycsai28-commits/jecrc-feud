# Templates

Fill these in with your own content, then upload them on the `/admin` page.

### `questions-long.csv`
One row per answer. The easiest shape to work with in Excel or Google Sheets.

Columns: `round, question, answer, points`

Repeat the same question text on 8 consecutive rows — one row for each answer. The
app groups them back into a single question automatically.

Wrap any field containing a comma in `"double quotes"`. Excel does this for you.

### `audience.txt`
One person per line. Everything after the comma is optional and appears in smaller
text under their name on the projector — use it for branch, section, roll number,
hostel block, whatever helps the anchor find them in the crowd.

```
Aayush Sharma, CSE-B
Priya Meena, ECE-A
Rohan Gupta
```

> **Do not leave any instruction or heading lines in this file.** Every non-blank
> line becomes a person the spinner can land on.

### The wide CSV shape

If you would rather keep one question per row, this also works:

```csv
round,question,a1,p1,a2,p2,a3,p3,a4,p4,a5,p5,a6,p6,a7,p7,a8,p8
1,"Your question","First",32,"Second",24,"Third",15,"Fourth",11,"Fifth",8,"Sixth",5,"Seventh",3,"Eighth",2
```

---

## Points: how many should an answer be worth?

In the real show the numbers come from a 100-person survey, so the 8 answers add up
to roughly 100. Copy that feel:

| Rank | Typical points |
|---|---|
| 1 | 30–40 |
| 2 | 20–25 |
| 3 | 12–18 |
| 4 | 9–12 |
| 5 | 6–9 |
| 6 | 4–6 |
| 7 | 2–4 |
| 8 | 1–3 |

It does not have to be exact. Highest first is what matters — the board always reads
top to bottom.
