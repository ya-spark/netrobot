/** What a thing on a page is, and what it would send, as the page itself has it. */
export interface Found {
  /** How it is filled in, or that it never is. */
  kind: 'secret' | 'file' | 'check' | 'select' | 'text';
  /** What a person would call it. */
  name: string;
  /** What goes in here says something about a person. Words to search with, and filters, do not. */
  personal: boolean;
  /** Enter is what sends it off, not a click. */
  enters: boolean;
  /** Pressing it sends the form it is in. */
  submits: 'no' | 'search' | 'details';
  button: string;
  /** Where the form goes, if the page says so. */
  goesTo: string;
  fields: { field: string; value: string }[];
  /** What is sent too, though a person does not see it on the page. */
  hidden: { field: string; value: string }[];
  buys: boolean;
}

/** This runs in the page, so it can use nothing from outside of itself. */
export function inspect(element: Element): Found {
  const text = (value: string | null | undefined) => (value ?? '').replace(/\s+/g, ' ').trim();
  // The words of a label, without what is in a field inside it.
  const labelled = (label: HTMLLabelElement) => {
    const copy = label.cloneNode(true) as HTMLLabelElement;
    for (const field of copy.querySelectorAll('select, textarea, input')) field.remove();
    return copy.textContent;
  };
  const labelOf = (field: HTMLInputElement) =>
    text(field.getAttribute('aria-label')) ||
    text([...(field.labels ?? [])].map(labelled).join(' ')) ||
    text(field.placeholder);
  const kindOf = (field: HTMLInputElement): Found['kind'] => {
    const hint = `${field.autocomplete ?? ''} ${field.name ?? ''} ${field.id ?? ''}`;
    if (field.type === 'password' || /\bcc-|card.?(num|no)|cvc|cvv|one-time-code/i.test(hint)) {
      return 'secret';
    }
    if (field.type === 'file') return 'file';
    if (field.type === 'checkbox' || field.type === 'radio') return 'check';
    return field.tagName === 'SELECT' ? 'select' : 'text';
  };
  const isButton = (field: Element) =>
    field.tagName === 'BUTTON' ||
    /^(submit|button|image|reset)$/.test((field as HTMLInputElement).type);

  /** A field to search with. If in doubt it is not, and then the person is asked. */
  const isSearch = (field: HTMLInputElement) => {
    const plain = field.tagName === 'TEXTAREA' || /^(text|search)$/.test(field.type);
    if (!plain || !/^(on|off|)$/.test(field.autocomplete ?? '')) return false;
    const label = labelOf(field);
    if (/\b(name|address|passport|phone|e-?mail|birth|number|account)\b/i.test(label)) return false;
    if (label) return /search|keyword|looking for|such(e|en)\b|buscar|recherch|cerca/i.test(label);
    return field.type === 'search' || /^(q|s|k|query|search\w*|keywords?)$/i.test(field.name);
  };

  const own = (element.closest('button, input, a, textarea, select') ??
    element) as HTMLInputElement;
  const { form } = own;
  const all = (
    form ? [...form.elements] : [...document.querySelectorAll('input, textarea, select')]
  ).filter(
    (item) =>
      /^(INPUT|TEXTAREA|SELECT)$/.test(item.tagName) &&
      !isButton(item) &&
      !item.matches(':disabled') &&
      (form || !(item as HTMLInputElement).form),
  ) as HTMLInputElement[];
  const typedIn = (field: HTMLInputElement) => field.type !== 'hidden' && kindOf(field) === 'text';
  const asksDetails = all.some((field) => typedIn(field) && !isSearch(field));

  const kind = kindOf(own);
  const enters = own.tagName === 'INPUT' && !isButton(own) && kind !== 'check';
  const method = own.getAttribute('formmethod') ?? form?.getAttribute('method') ?? 'get';
  const action = own.getAttribute('formaction') ?? form?.getAttribute('action') ?? '';
  const sends = !!form && (enters || (isButton(own) && /^(submit|image)$/.test(own.type)));

  const fields: Found['fields'] = [];
  const hidden: Found['hidden'] = [];
  const pays =
    /\b(buy|pay|purchase|order|checkout|check out|subscribe|donate|book|bid|kaufen|bestellen|acheter|payer|comprar|pagar)\b/i;
  const money =
    /\b(amount|price|total|cost|fee|sum|donat\w*|tip|payment|currency|betrag|preis|montant|importe)\b/i;
  const sum = /[$€£¥₹]\s?\d|\d\s?([$€£¥₹]|(USD|EUR|GBP|INR|JPY|CHF|CAD|AUD)\b)/;
  // "totalAmount" and "total_amount" are words too.
  const words = (name: string) => name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
  let buys = false;
  for (const field of all) {
    const name = labelOf(field) || field.name || 'A field without a name';
    const what = kindOf(field);
    const value =
      field.type === 'password'
        ? field.value && '(hidden)'
        : what === 'check'
          ? field.checked
            ? 'yes'
            : 'no'
          : what === 'select'
            ? [...(field as unknown as HTMLSelectElement).selectedOptions]
                .map((option) => text(option.textContent))
                .join(', ')
            : field.value;
    if (/\bcc-/.test(field.autocomplete ?? '')) buys = true;
    if (/[1-9]/.test(value) && money.test(words(`${name} ${field.name}`))) buys = true;
    // One that is laid out of sight counts as hidden, except a box that a label stands for.
    const seen =
      field.type !== 'hidden' &&
      ((what === 'check' && !!field.labels?.length) ||
        (field.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
          field.getBoundingClientRect().width > 2 &&
          field.getBoundingClientRect().right > 0 &&
          field.getBoundingClientRect().bottom + window.scrollY > 0));
    (seen ? fields : hidden).push({ field: seen ? name : field.name || name, value });
  }
  const isPressed = isButton(own);
  if (sends && isPressed && own.name && own.value && own.value !== text(own.textContent)) {
    hidden.push({ field: own.name, value: own.value });
    if (/[1-9]/.test(own.value) && money.test(words(own.name))) buys = true;
  }
  const said = text(own.getAttribute('aria-label')) || text(own.textContent);
  const button =
    said || (isPressed && text(own.value)) || labelOf(own) || 'a button without a name';
  if (pays.test(button) || sum.test(button) || (form && sum.test(form.innerText))) buys = true;

  return {
    kind,
    name: labelOf(own) || own.name || 'A field without a name',
    // A choice is a filter, unless it stands beside something that a person tells about themselves.
    personal:
      kind === 'text' ? !isSearch(own) : asksDetails || (!!form && method.toLowerCase() !== 'get'),
    enters,
    submits: !sends
      ? 'no'
      : method.toLowerCase() !== 'get' ||
          all.some(
            (field) =>
              kindOf(field) === 'secret' ||
              kindOf(field) === 'file' ||
              /^(email|tel|date)$/.test(field.type) ||
              (typedIn(field) && field.value !== '' && !isSearch(field)),
          )
        ? 'details'
        : 'search',
    button: button.slice(0, 200),
    goesTo:
      sends && URL.canParse(action, document.baseURI) ? new URL(action, document.baseURI).href : '',
    fields,
    hidden,
    buys,
  };
}
