/** Small DOM and fetch helpers shared by the pages. */

/**
 * Create an element. Keys containing a dash (aria-*, data-*, role) go through
 * setAttribute; everything else is assigned as a DOM property.
 */
export const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key.includes('-') || key === 'role') node.setAttribute(key, value);
    else node[key] = value;
  }
  append(node, children);
  return node;
};

function append(node, children) {
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

export const clear = (node) => {
  while (node.firstChild) node.firstChild.remove();
  return node;
};

export const fill = (node, ...children) => append(clear(node), children);

/** Set textContent only when it changed, so patching never disturbs the DOM. */
export const setText = (node, text) => {
  const next = String(text);
  if (node.textContent !== next) node.textContent = next;
};

export const setClass = (node, name, on) => node.classList.toggle(name, Boolean(on));

export async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: options.body ? { 'Content-Type': 'application/json' } : {},
    ...options,
  });
  const payload = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(payload.error || `Request failed (${res.status})`);
  return payload;
}
