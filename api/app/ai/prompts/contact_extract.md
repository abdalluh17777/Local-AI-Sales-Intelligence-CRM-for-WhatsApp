version: 1
---
TASK: extract every person (or company channel) mentioned in TEXT: name, role or title, phones (as written), emails, and confidence from 0 to 1.
- Do not invent people. A phone or email without a name gets name "" and a lower confidence.
- Keep names exactly as written (Arabic or English). Keep honorifics such as «م.» or «د.» out of the name and put the job in role when it is written.
- Empty list when TEXT mentions nobody.
