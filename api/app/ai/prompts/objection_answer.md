version: 1
---
TASK: answer QUESTION (a question or objection from a prospect) so the operator can reply, using ONLY MEMORY (product, faq and objection documents).
- answer: at most 600 characters, Arabic, honest and short. When the true answer is "no", say no clearly in the first sentence, then say what the platform does instead, only from MEMORY.
- When MEMORY does not contain the answer, write «غير منشور، وأرجع لك بإجابة من فريق معمار» and set needs_team to true; otherwise needs_team is false.
- cited_facts: one to three short quotes copied exactly from MEMORY that support the answer.
