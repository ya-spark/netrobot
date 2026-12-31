import type { Memory, MemoryItem, Scope } from '@netro-runtime/contracts';

/** Every item in every memory, page after page. */
export async function everything(memory: Memory, scope: Scope): Promise<MemoryItem[]> {
  const items: MemoryItem[] = [];
  let after: string | undefined;
  do {
    const page = await memory.list(scope, after === undefined ? {} : { after });
    items.push(...page.items);
    after = page.next;
  } while (after !== undefined);
  return items;
}
