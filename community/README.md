# Community agents

Each folder under `agents/` is an agent anyone can add to their NetroBot. On the New agent page,
paste the link to the folder, read it, and choose to add it.

A folder holds only text:

- `AGENT.md`: the name, role and, if wanted, a schedule and the tools it asks for, between two
  lines of dashes. The rest is its instructions.
- `skills/<name>/SKILL.md`: skills that come with it, if any. Their text is added to the
  agent's instructions when it is added, as only Netro has skills.

An agent arrives with no tools and no permissions, and its schedule is off. To share one, add its
folder here with a pull request.

| Agent                                 | What it does                                   |
| ------------------------------------- | ---------------------------------------------- |
| [Study tracker](agents/study-tracker) | Plans your study, reminds you, and keeps track |
