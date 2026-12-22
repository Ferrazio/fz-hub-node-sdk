import { LOCALITY_TAGS, ROUTE_LOCALITY } from '../generated/locality.js';

/** Where an operation is answered: the hub, the store server, or both in an order. */
export type Locality = 'local_first' | 'remote_first' | 'remote_only' | 'local_only';
/** What a write does while the hub is out of reach. */
export type OfflineWrite = 'queue' | 'reject' | 'read_only';
/** Which way the data travels between the store server and the hub. */
export type SyncDirection = 'up' | 'down' | 'both' | 'none';
/** Who wins when the same record changed on both sides. */
export type ConflictPolicy = 'hub_wins' | 'local_wins' | 'merge' | 'append_only' | 'none';
/** Which side owns the record. */
export type DataOwner = 'hub' | 'store';

/** The `x-fz-locality` label the gateway puts on each operation of the OpenAPI document. */
export interface OperationLocality {
  locality: Locality;
  offline_write: OfflineWrite;
  sync: SyncDirection;
  conflict: ConflictPolicy;
  owner: DataOwner;
}

interface Template {
  pattern: RegExp;
  literals: number;
  tag: number;
}

let templates: Map<string, Template[]> | undefined;

function compiled(): Map<string, Template[]> {
  if (templates) return templates;
  templates = new Map();
  for (const [route, tag] of Object.entries(ROUTE_LOCALITY)) {
    const space = route.indexOf(' ');
    const path = route.slice(space + 1);
    if (!path.includes('{')) continue;
    const segments = path.split('/');
    const source = segments.map((segment) => (segment.startsWith('{') && segment.endsWith('}') ? '[^/]+' : segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))).join('/');
    const key = `${route.slice(0, space)} ${segments.length}`;
    const list = templates.get(key) ?? [];
    list.push({ pattern: new RegExp(`^${source}$`), literals: segments.filter((segment) => !segment.startsWith('{')).length, tag });
    templates.set(key, list);
  }
  // A literal segment beats a parameter: `/x/pair` before `/x/{id}`.
  for (const list of templates.values()) list.sort((a, b) => b.literals - a.literals);
  return templates;
}

/**
 * The `x-fz-locality` label of an operation, so a client can route it to the
 * hub or to the store server and decide what to do offline.
 *
 * `path` may be the template of the document (`/v1/sales/orders/{id}`) or a
 * concrete path (`/v1/sales/orders/123?x=1`); the query is ignored. Returns
 * `undefined` for a route the document does not list or does not label.
 */
export function localityOf(method: string, path: string): OperationLocality | undefined {
  const verb = method.toUpperCase();
  const bare = path.split(/[?#]/, 1)[0]!;
  // Trailing slashes trimmed by hand: `/\/+$/` is quadratic on a long run of `/`.
  let end = bare.length;
  while (end > 0 && bare.charCodeAt(end - 1) === 47) end--;
  const clean = bare.slice(0, end) || '/';
  const exact = ROUTE_LOCALITY[`${verb} ${clean}`];
  if (exact !== undefined) return LOCALITY_TAGS[exact];
  const segments = clean.split('/');
  for (const template of compiled().get(`${verb} ${segments.length}`) ?? []) {
    if (template.pattern.test(clean)) return LOCALITY_TAGS[template.tag];
  }
  return undefined;
}
