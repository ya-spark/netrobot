import {
  type Change,
  type Core,
  definePlugin,
  type Effect,
  healthy,
  type Json,
  PluginFailure,
  type Scope,
  type ToolInfo,
  type Tools,
} from '@netro-runtime/plugin-sdk';

type Input = Record<string, unknown>;

interface Tool {
  description: string;
  /** Each argument, with what it is. A name ending in "?" may be left out. */
  input?: Record<string, string>;
  run(scope: Scope, input: Input): Promise<Json>;
}

const effects: Record<string, Effect> = {
  send: 'send',
  post: 'post',
  delete: 'delete',
  change: 'change',
  run: 'run',
};

const text = (input: Input, name: string): string => {
  const value = input[name];
  if (typeof value !== 'string' || value.trim() === '') {
    throw new PluginFailure('invalid', `Give "${name}".`);
  }
  return value.trim();
};

/** Arguments are texts, and settings can also be a number or a yes or no. */
const valueOf = (value: string): Json =>
  /^(true|false|-?\d+(\.\d+)?)$/.test(value) ? (JSON.parse(value) as Json) : value;

function tools(core: Core): Record<string, Tool> {
  const agents = () => core.use('agents');
  const gateways = () => core.use('gateways');
  const automation = () => core.use('automation');

  /** By name, as a person would say it. */
  async function one<T extends { name: string }>(all: T[], name: string, what: string): Promise<T> {
    const wanted = name.toLowerCase();
    const found =
      all.find((item) => item.name.toLowerCase() === wanted) ??
      all.find((item) => item.name.toLowerCase().includes(wanted));
    if (!found) {
      const names = all.map((item) => item.name).join(', ') || 'none';
      throw new PluginFailure('not_found', `There is no ${what} "${name}". There are: ${names}.`);
    }
    return found;
  }
  const agent = async (scope: Scope, name: string) =>
    one(await (await agents()).list(scope), name, 'agent');
  const schedule = async (scope: Scope, name: string) =>
    one(await (await automation()).list(scope), name, 'schedule');

  async function change(scope: Scope, what: Change): Promise<Json> {
    const done = await core.manage.change(scope, what);
    return done.status === 'done'
      ? { done: true }
      : { waiting: 'It waits for the user to press a button in NetroBot.' };
  }

  async function groups(scope: Scope, names: unknown): Promise<string[]> {
    if (typeof names !== 'string' || names.trim() === '') return [];
    const all = await (await gateways()).list(scope);
    return Promise.all(
      names.split(',').map(async (name) => (await one(all, name.trim(), 'gateway')).id),
    );
  }

  /** Every agent is given its skills on purpose, so that a fitting one is not forgotten. */
  async function skills(scope: Scope, names: unknown): Promise<string[]> {
    const all = await (await agents()).skills(scope);
    if (typeof names !== 'string' || names.trim() === '') {
      if (all.length === 0) return [];
      const list = all.map(({ name, description }) => `${name} (${description})`).join('; ');
      throw new PluginFailure(
        'invalid',
        `Give "skills": the names of those that fit the job, or "none". There are: ${list}.`,
      );
    }
    if (names.trim().toLowerCase() === 'none') return [];
    return Promise.all(
      names.split(',').map(async (name) => (await one(all, name.trim(), 'skill')).id),
    );
  }

  return {
    list_agents: {
      description: 'Lists the agents.',
      run: async (scope) =>
        (await (await agents()).list(scope)).map(({ name, role }) => ({ name, role })),
    },
    list_starter_agents: {
      description: 'Lists ready-made agents that can be created.',
      run: async (scope) =>
        (await (await agents()).templates(scope))
          .filter(({ templateId }) => templateId !== 'assistant')
          .map(({ name, role, instructions }) => ({
            name,
            role,
            instructions,
          })),
    },
    list_skills: {
      description: 'Lists the skills, which are written instructions an agent can be given.',
      run: async (scope) =>
        (await (await agents()).skills(scope)).map(({ name, description }) => ({
          name,
          description,
        })),
    },
    read_skill: {
      description: 'Reads the instructions of a skill.',
      input: { skill: 'Its name.' },
      async run(scope, input) {
        const all = await (await agents()).skills(scope);
        const { name, description, text: body } = await one(all, text(input, 'skill'), 'skill');
        return { name, description, instructions: body };
      },
    },
    create_skill: {
      description:
        'Writes a skill: instructions for a job that comes up again. You use it once the user agrees. To give it to another agent, use change_agent afterwards.',
      input: {
        name: 'A short name.',
        description: 'What it is for, and when to use it, in one line.',
        instructions: 'What to do, step by step.',
      },
      async run(scope, input) {
        const name = text(input, 'name');
        const all = await (await agents()).skills(scope);
        if (all.some((skill) => skill.name.toLowerCase() === name.toLowerCase())) {
          throw new PluginFailure('invalid', `There is a skill "${name}" already. Change it.`);
        }
        return change(scope, {
          type: 'skill.save',
          skill: {
            name,
            description: text(input, 'description'),
            text: text(input, 'instructions'),
            files: [],
            madeBy: 'agent',
          },
        });
      },
    },
    change_skill: {
      description: 'Changes a skill. Read it first, and give the whole of the new instructions.',
      input: {
        skill: 'Its name.',
        'description?': 'What it is for, in one line.',
        'instructions?': 'All of the new instructions.',
      },
      async run(scope, input) {
        const all = await (await agents()).skills(scope);
        const found = await one(all, text(input, 'skill'), 'skill');
        return change(scope, {
          type: 'skill.save',
          skill: {
            ...found,
            ...(typeof input.description === 'string' && { description: input.description }),
            ...(typeof input.instructions === 'string' && { text: input.instructions }),
          },
        });
      },
    },
    delete_skill: {
      description: 'Deletes a skill.',
      input: { skill: 'Its name.' },
      async run(scope, input) {
        const all = await (await agents()).skills(scope);
        const { id } = await one(all, text(input, 'skill'), 'skill');
        return change(scope, { type: 'skill.delete', skillId: id });
      },
    },
    list_tool_groups: {
      description: 'Lists the gateways, which are what an agent can be given access to.',
      run: async (scope) => (await (await gateways()).list(scope)).map(({ name }) => ({ name })),
    },
    list_schedules: {
      description: 'Lists the schedules.',
      run: async (scope) =>
        (await (await automation()).list(scope)).map(({ name, on, paused }) => ({
          name,
          on: on as Json,
          paused,
        })),
    },
    list_plugins: {
      description: 'Lists the plugins that are running.',
      run: async (scope) =>
        (await core.manage.plugins(scope)).map(({ id, type, state }) => ({ id, type, state })),
    },
    list_rules: {
      description: 'Lists the permission rules.',
      run: async (scope) => (await (await core.use('safety')).rules(scope)) as unknown as Json,
    },
    recent_activity: {
      description: 'What the agents did lately, newest first.',
      input: { 'since?': 'An ISO date and time.' },
      async run(scope, input) {
        const since = typeof input.since === 'string' ? input.since : undefined;
        const page = await core.manage.activity(scope, { ...(since && { since }) });
        const names = await (await agents()).list(scope);
        return page.items.slice(0, 50).map(({ at, by, summary, result }) => ({
          at,
          who: names.find(({ id }) => id === by.id)?.name ?? by.type,
          summary,
          result,
        }));
      },
    },
    ask_agent: {
      description: 'Gives one simple task to another agent, and brings back what it said.',
      input: { agent: 'Its name.', task: 'Everything it needs to know.' },
      run: async (scope, input) =>
        core.manage.pass(scope, (await agent(scope, text(input, 'agent'))).id, text(input, 'task')),
    },
    create_agent: {
      description: 'Creates an agent.',
      input: {
        name: 'Its name.',
        instructions: 'What it does and how.',
        'role?': 'A few words.',
        'skills?':
          'Names of the skills that fit its job, separated by commas, or "none". See list_skills.',
        'gateways?': 'Names of gateways it needs, separated by commas. Usually leave out.',
      },
      run: async (scope, input) =>
        change(scope, {
          type: 'agent.save',
          agent: {
            name: text(input, 'name'),
            role: typeof input.role === 'string' ? input.role : '',
            instructions: text(input, 'instructions'),
            gatewayIds: await groups(scope, input.gateways),
            skillIds: await skills(scope, input.skills),
          },
        }),
    },
    change_agent: {
      description: 'Changes an agent.',
      input: {
        agent: 'Its name.',
        'instructions?': 'New instructions.',
        'skills?': 'Every skill it should have, separated by commas, or "none".',
        'gateways?': 'Every gateway it should have, separated by commas.',
      },
      async run(scope, input) {
        const found = await agent(scope, text(input, 'agent'));
        return change(scope, {
          type: 'agent.save',
          agent: {
            ...found,
            ...(typeof input.instructions === 'string' && { instructions: input.instructions }),
            ...(typeof input.skills === 'string' && {
              skillIds: await skills(scope, input.skills),
            }),
            ...(typeof input.gateways === 'string' && {
              gatewayIds: await groups(scope, input.gateways),
            }),
          },
        });
      },
    },
    delete_agent: {
      description: 'Deletes an agent.',
      input: { agent: 'Its name.' },
      run: async (scope, input) =>
        change(scope, {
          type: 'agent.delete',
          agentId: (await agent(scope, text(input, 'agent'))).id,
        }),
    },
    create_schedule: {
      description: 'Has an agent do something at set times.',
      input: {
        name: 'A short name.',
        agent: 'Which agent does it.',
        task: 'What it is told each time.',
        cron: 'When, as a cron expression such as "0 9 * * *".',
        timeZone: 'Such as "Australia/Sydney".',
      },
      run: async (scope, input) =>
        change(scope, {
          type: 'schedule.save',
          rule: {
            name: text(input, 'name'),
            on: { type: 'time', cron: text(input, 'cron'), timeZone: text(input, 'timeZone') },
            start: {
              type: 'agent',
              agentId: (await agent(scope, text(input, 'agent'))).id,
              text: text(input, 'task'),
            },
            paused: false,
          },
        }),
    },
    pause_schedule: {
      description: 'Pauses a schedule.',
      input: { schedule: 'Its name.' },
      run: async (scope, input) =>
        change(scope, {
          type: 'schedule.pause',
          ruleId: (await schedule(scope, text(input, 'schedule'))).id,
        }),
    },
    delete_schedule: {
      description: 'Deletes a schedule.',
      input: { schedule: 'Its name.' },
      run: async (scope, input) =>
        change(scope, {
          type: 'schedule.delete',
          ruleId: (await schedule(scope, text(input, 'schedule'))).id,
        }),
    },
    limit_agents: {
      description:
        'Stops an agent, or every agent, from doing a kind of thing, or makes it ask first.',
      input: {
        agent: 'Its name, or "every".',
        action: 'One of: send, post, delete, change, run.',
        answer: '"deny" to stop it, or "ask" to make it ask first.',
      },
      async run(scope, input) {
        const who = text(input, 'agent');
        const effect = effects[text(input, 'action')];
        if (!effect)
          throw new PluginFailure('invalid', 'Choose send, post, delete, change or run.');
        const answer = text(input, 'answer');
        if (answer !== 'deny' && answer !== 'ask') {
          throw new PluginFailure('invalid', 'Choose "deny" or "ask".');
        }
        return change(scope, {
          type: 'permission.save',
          rule: {
            agentId: who === 'every' ? 'every' : (await agent(scope, who)).id,
            action: { effect },
            only: {},
            answer,
          },
        });
      },
    },
    delete_rule: {
      description: 'Deletes a permission rule.',
      input: { rule: 'Its id, from list_rules.' },
      run: (scope, input) =>
        change(scope, { type: 'permission.delete', ruleId: text(input, 'rule') }),
    },
    add_plugin: {
      description: 'Adds a plugin from a link, or brings back one that was deleted.',
      input: { from: 'A link, or the id of a deleted plugin such as "telegram".' },
      run: (scope, input) => change(scope, { type: 'plugin.add', from: text(input, 'from') }),
    },
    delete_plugin: {
      description: 'Deletes a plugin.',
      input: { plugin: 'Its id, from list_plugins.' },
      run: (scope, input) =>
        change(scope, { type: 'plugin.delete', pluginId: text(input, 'plugin') }),
    },
    change_plugin_setting: {
      description:
        'Changes one setting of a plugin. A name that does not exist is answered with those that do. The user types keys and passwords on the Plugins screen.',
      input: {
        plugin: 'Its id, from list_plugins.',
        setting: 'The name of the setting.',
        value: 'A text, a number, or true or false.',
      },
      run: (scope, input) =>
        change(scope, {
          type: 'plugin.settings',
          pluginId: text(input, 'plugin'),
          settings: { [text(input, 'setting')]: valueOf(text(input, 'value')) },
        }),
    },
    stop_everything: {
      description: 'Pauses everything: no agent acts until the user starts it again.',
      run: (scope) => change(scope, { type: 'everything.pause' }),
    },
    resume_everything: {
      description: 'Starts everything again after a pause.',
      run: (scope) => change(scope, { type: 'everything.resume' }),
    },
  };
}

function describe(name: string, { description, input = {} }: Tool): ToolInfo {
  const fields = Object.entries(input).map(([key, about]) => ({
    key: key.replace('?', ''),
    needed: !key.endsWith('?'),
    about,
  }));
  return {
    name,
    description,
    input: {
      type: 'object',
      properties: Object.fromEntries(
        fields.map(({ key, about }) => [key, { type: 'string', description: about }]),
      ),
      required: fields.filter(({ needed }) => needed).map(({ key }) => key),
    },
  };
}

function manage(core: Core): Tools {
  const all = tools(core);
  return {
    ...healthy,
    list: async () => Object.entries(all).map(([name, tool]) => describe(name, tool)),
    async call(scope, { tool, input }) {
      const found = all[tool];
      if (!found) throw new PluginFailure('not_found', 'There is no such tool.');
      return found.run(scope, (input ?? {}) as Input);
    },
  };
}

export default definePlugin('tools', {
  start: async (core) => manage(core),
  async stop() {},
});
