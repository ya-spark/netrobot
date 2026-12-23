export async function searchWeb(
  query: string,
  key: string | undefined,
  request: typeof fetch = fetch,
): Promise<{ title: string; url: string; text: string }[]> {
  if (!key) {
    throw new Error('Searching needs a key. Add one for Web under Gateways.');
  }
  const response = await request('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ query, max_results: 6 }),
    redirect: 'error',
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status === 401) throw new Error('The search key was not accepted.');
  if ([429, 432, 433].includes(response.status)) {
    throw new Error('The search limit is reached for now.');
  }
  if (!response.ok) throw new Error(`Searching did not work (${response.status}).`);
  const { results } = (await response.json()) as {
    results: { title: string; url: string; content: string }[];
  };
  return results.map(({ title, url, content }) => ({ title, url, text: content }));
}
