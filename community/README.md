# Community agents

Each folder under `agents/` is an agent anyone can add. They come with NetroBot, under **Plugins**,
**Agents**. For one that is newer than your NetroBot, or in another place, press **Import from a
file or link** there and paste the link to its folder. You read it before anything is added.

A folder holds only text:

- `AGENT.md`: the name, role and, if wanted, a schedule and the tools it asks for, between two
  lines of dashes. The rest is its instructions.
- `skills/<name>/SKILL.md`: skills that come with it, if any. Their text is added to the
  agent's instructions when it is added, as only Netro has skills.

`AGENT.md` can also have `about`, a sentence or two for the catalogue, and `settings`, which the
person fills in while adding it:

```yaml
settings:
  - id: city
    label: City or suburb
    help: Such as Paddington, Brisbane
  - id: goal
    label: What you want to do
    type: choice # or text, or number
    options: [Buy, Rent]
    value: Buy
```

What they fill in is added to the end of the agent's instructions, where they can change it later.

An agent arrives with no tools and no permissions, and its schedule is off. To share one, add its
folder here with a pull request.

| Agent                                         | What it does                                                |
| --------------------------------------------- | ----------------------------------------------------------- |
| [Bill watcher](agents/bill-watcher)           | Finds bills and subscriptions in your mail, and what is due |
| [Meal planner](agents/meal-planner)           | Plans the week's meals and writes the shopping list         |
| [Property research](agents/property-research) | Finds homes that fit, and what the area is like             |
| [Study tracker](agents/study-tracker)         | Plans your study, reminds you, and keeps track              |
| [Trip planner](agents/trip-planner)           | Plans a trip day by day, with links                         |
