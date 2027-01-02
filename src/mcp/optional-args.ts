/**
 * 外のツールの、付けなくてよい引数の扱い。
 *
 * 手元のモデルは、ツールの引数を文法で縛って書き、その文法は、引数の名前を全部必須として扱う（node-llama-cpp 3.22 の文書:
 * "All the parameters passed to a function are considered required by the schema"）。付けなくてよい引数にも、何かを書くしかない。
 * 本物の GitHub と Qwen3.5-4B で通した回（2027-01-02）:
 *   ・list_issues の since に空の文字列を書き、「Invalid datetime for since」と断られ、同じ呼び出しを 3 回繰り返して止まった
 *   ・list_pull_requests の head と base に "all" と書き、その名前のブランチの PR を探して 0 件が返り、
 *     「open の PR はありません」と答えた（本物は 3 件）
 *
 * 直しは、見せる形と渡す形を組にする。
 *   1. 見せる形（`nullableOptional`）: 付けなくてよい引数を「値か null」にする。付けない引数に、null を選べる
 *      （同じ文書が勧める形: "to either set the property to null or assign it a value"）
 *   2. 渡す形（`dropEmptyOptional`）: 付けなくてよい引数の、null と空の値を落とす。相手には、付けなかったのと同じ形で届く
 *
 * 付けなくてよい引数は、形の `properties` に在って、`required` に無い名前（`required` が無ければ、全部。JSON Schema の決まり）。
 * 形を出していない相手（`properties` が無い）には、どちらも何もしない。
 *
 * 組み込みのツールも、手元のモデルには同じ形で見せる（`src/runtime/inproc.ts`）。落とすのは null だけ（`dropNullOptional`）。
 */

type Schema = Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 付けなくてよい引数の名前。形を出していない相手は、空。 */
function optionalKeys(schema: Schema | undefined): Set<string> {
  const props = schema?.properties;
  if (!isRecord(props)) return new Set();
  const required = Array.isArray(schema?.required) ? schema.required : [];
  const must = new Set(required.filter((k): k is string => typeof k === 'string'));
  return new Set(Object.keys(props).filter((k) => !must.has(k)));
}

/** 値が空か（空の文字列・空白だけの文字列・空の並び・空の入れ物・null）。0 と false は値。 */
function isEmptyValue(value: unknown): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim() === '';
  if (Array.isArray(value)) return value.length === 0;
  return typeof value === 'object' && Object.keys(value).length === 0;
}

/**
 * 外のツールに渡す引数から、付けなくてよい引数の、null と空の値を落とす。
 *
 * 必須の引数は、空でもそのまま渡す（落とすと、足りない引数を相手が言えなくなる）。0 と false は値として残す。
 * 形に名前の無い引数も、そのまま渡す（付けなくてよいと分かっているのは、形に在る名前だけ）。
 * 付けなくてよい引数を、空の文字列で消す使い方（本文を空にする、など）は、ここを通るとできない。手元のモデルが、思い付かない引数を
 * 空の文字列で埋めるのと、見分けが付かないため
 */
export function dropEmptyOptional<T>(args: T, schema: Schema | undefined): T {
  if (!isRecord(args)) return args;
  const optional = optionalKeys(schema);
  if (optional.size === 0) return args;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(args)) {
    if (optional.has(key) && isEmptyValue(value)) continue;
    out[key] = value;
  }
  return out as T;
}

/**
 * モデルが書いた引数から、付けなくてよい引数の null だけを落とす（null は「付けない」の意味で書かせているので、付けなかったのと同じ形にする）。
 * 空の文字列は残す。組み込みのツールでは値（`edit_file` の `replace: ''` は、消す直し）なので、落とすかは受け取る側が決める
 */
export function dropNullOptional<T>(args: T, schema: Schema | undefined): T {
  if (!isRecord(args)) return args;
  const optional = optionalKeys(schema);
  return Object.fromEntries(Object.entries(args).filter(([key, value]) => value !== null || !optional.has(key))) as T;
}

/** 型に null を足すだけで済む型（文法が、型の並びをそのまま読む）。 */
const PLAIN_TYPES: ReadonlySet<string> = new Set(['string', 'number', 'integer', 'boolean']);
/** 文字列の、長さや形の縛り。型を並びにすると、文法がこの縛りを読まなくなるので、null との二択で包む。 */
const STRING_LIMITS: readonly string[] = ['minLength', 'maxLength', 'format', 'pattern'];

/** その形が、null を書けるか。 */
export function allowsNull(prop: unknown): boolean {
  if (!isRecord(prop)) return false;
  if (prop.type === 'null' || (Array.isArray(prop.type) && prop.type.includes('null'))) return true;
  if (Array.isArray(prop.enum) && prop.enum.includes(null)) return true;
  if ('const' in prop && prop.const === null) return true;
  for (const key of ['oneOf', 'anyOf']) {
    const list = prop[key];
    if (Array.isArray(list) && list.some(allowsNull)) return true;
  }
  return false;
}

/** 引数 1 つの形を、「値か null」にする。 */
function orNull(prop: unknown): unknown {
  // 形の無い引数（`{}`）は、何でも書ける。足す物が無い
  if (!isRecord(prop) || Object.keys(prop).length === 0 || allowsNull(prop)) return prop;
  const type = prop.type;
  if (Array.isArray(prop.enum)) {
    return { ...prop, ...(typeof type === 'string' ? { type: [type, 'null'] } : {}), enum: [...prop.enum, null] };
  }
  if (typeof type === 'string' && PLAIN_TYPES.has(type) && !STRING_LIMITS.some((k) => k in prop)) {
    return { ...prop, type: [type, 'null'] };
  }
  if (Array.isArray(type) && type.every((t) => typeof t === 'string' && PLAIN_TYPES.has(t))) {
    return { ...prop, type: [...type, 'null'] };
  }
  // 並び・入れ物・縛りのある文字列は、形をそのまま残して、null との二択で包む。説明は、モデルが読む外側に出す
  const { description, ...rest } = prop;
  return { ...(typeof description === 'string' ? { description } : {}), oneOf: [{ type: 'null' }, rest] };
}

/**
 * モデルに見せる引数の形で、付けなくてよい引数を「値か null」にする。必須の引数は、そのまま。
 * もらった形は書き換えない。変える所が無ければ、もらった形をそのまま返す
 */
export function nullableOptional(schema: Schema): Schema {
  const optional = optionalKeys(schema);
  if (optional.size === 0) return schema;
  const props = schema.properties as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, prop] of Object.entries(props)) out[key] = optional.has(key) ? orNull(prop) : prop;
  return { ...schema, properties: out };
}
