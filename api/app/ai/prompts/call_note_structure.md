version: 2
---
TASK: structure the call TRANSCRIPT (or the operator's call memo) for the CRM.
- interaction.outcome: one of reached_decision_maker, interested, demo_booked, callback, not_interested, wrong_person, no_answer, other.
- interaction.next_action: one concrete next action in Arabic.
- interaction.contacts: people mentioned, each {name, role, phone, email}; "" for anything not said.
- summary: at most 3 Arabic sentences.
Use only what TRANSCRIPT says.
