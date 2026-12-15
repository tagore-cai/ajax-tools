/** common-utils 公开 API 的类型契约；只编译，不运行。 */
import {
  hashQueryEntriesOf,
  parseQueryString,
  parseUrlParts,
  queryOf,
  searchEntriesOf,
  type ParsedQuery,
  type ParsedUrlParts,
  type QueryEntry,
} from '../src/index';

const parts: ParsedUrlParts | null = parseUrlParts('https://app.test/#/orders?tag[]=a&tag[]=b');
const search: QueryEntry[] = searchEntriesOf('https://app.test/orders?tag=a&tag=b');
const hash: QueryEntry[] = hashQueryEntriesOf('https://app.test/#/orders?tag=a&tag=b');
const query: ParsedQuery = queryOf('https://app.test/orders?filter[user][id]=7');
const parsed: ParsedQuery = parseQueryString('?tag=a&tag=b');

const path: string | undefined = parts?.hashPath;
const invalidParts: ParsedUrlParts | null = parseUrlParts('/orders');
const relativeParts: ParsedUrlParts | null = parseUrlParts('/orders', 'https://app.test');

void [path, search, hash, query, parsed, invalidParts, relativeParts];
