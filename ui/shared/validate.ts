// Validación mínima y estricta de los datos que llegan por IPC desde la interfaz.
// Sin dependencias para que funcione igual en el proceso principal y en las pruebas.

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

export type Validator<T> = (value: unknown, path: string) => T;

function fail(path: string, expected: string): never {
  throw new ValidationError(`Dato inválido en "${path}": se esperaba ${expected}`);
}

export const v = {
  string(opts: { max?: number; min?: number } = {}): Validator<string> {
    const max = opts.max ?? 10_000;
    const min = opts.min ?? 0;
    return (x, p) => {
      if (typeof x !== 'string') fail(p, 'texto');
      if (x.length > max || x.length < min) fail(p, `texto entre ${min} y ${max} caracteres`);
      if (x.includes('\u0000')) fail(p, 'texto sin caracteres nulos');
      return x;
    };
  },
  int(opts: { min?: number; max?: number } = {}): Validator<number> {
    return (x, p) => {
      if (typeof x !== 'number' || !Number.isInteger(x)) fail(p, 'número entero');
      if (opts.min !== undefined && x < opts.min) fail(p, `entero ≥ ${opts.min}`);
      if (opts.max !== undefined && x > opts.max) fail(p, `entero ≤ ${opts.max}`);
      return x;
    };
  },
  number(opts: { min?: number; max?: number } = {}): Validator<number> {
    return (x, p) => {
      if (typeof x !== 'number' || !Number.isFinite(x)) fail(p, 'número');
      if (opts.min !== undefined && x < opts.min) fail(p, `número ≥ ${opts.min}`);
      if (opts.max !== undefined && x > opts.max) fail(p, `número ≤ ${opts.max}`);
      return x;
    };
  },
  bool(): Validator<boolean> {
    return (x, p) => {
      if (typeof x !== 'boolean') fail(p, 'booleano');
      return x;
    };
  },
  literal<T extends string>(...values: T[]): Validator<T> {
    return (x, p) => {
      if (typeof x !== 'string' || !values.includes(x as T)) fail(p, `uno de: ${values.join(', ')}`);
      return x as T;
    };
  },
  array<T>(item: Validator<T>, opts: { max?: number } = {}): Validator<T[]> {
    const max = opts.max ?? 100_000;
    return (x, p) => {
      if (!Array.isArray(x)) fail(p, 'lista');
      if (x.length > max) fail(p, `lista de máximo ${max} elementos`);
      return x.map((el, i) => item(el, `${p}[${i}]`));
    };
  },
  optional<T>(inner: Validator<T>): Validator<T | undefined> {
    return (x, p) => (x === undefined ? undefined : inner(x, p));
  },
  nullable<T>(inner: Validator<T>): Validator<T | null> {
    return (x, p) => (x === null ? null : inner(x, p));
  },
  /** Diccionario {clave: valor} con límite de entradas; rechaza claves peligrosas (__proto__…). */
  record<V>(key: Validator<string>, val: Validator<V>, opts: { max?: number } = {}): Validator<Record<string, V>> {
    return (x, p) => {
      if (typeof x !== 'object' || x === null || Array.isArray(x)) fail(p, 'objeto');
      const entries = Object.entries(x as Record<string, unknown>);
      if (opts.max !== undefined && entries.length > opts.max) fail(p, `como mucho ${opts.max} entradas`);
      const out: Record<string, V> = Object.create(null);
      for (const [k, raw] of entries) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') fail(`${p}[${k}]`, 'una clave válida');
        key(k, `${p}[clave]`);
        out[k] = val(raw, `${p}.${k}`);
      }
      return out;
    };
  },
  object<S extends Record<string, Validator<unknown>>>(
    shape: S,
  ): Validator<{ [K in keyof S]: ReturnType<S[K]> }> {
    return (x, p) => {
      if (typeof x !== 'object' || x === null || Array.isArray(x)) fail(p, 'objeto');
      const obj = x as Record<string, unknown>;
      for (const key of Object.keys(obj)) {
        if (!(key in shape)) fail(`${p}.${key}`, 'ninguna propiedad extra');
      }
      const out: Record<string, unknown> = {};
      for (const key of Object.keys(shape)) {
        const val = shape[key](obj[key], `${p}.${key}`);
        if (val !== undefined) out[key] = val;
      }
      return out as { [K in keyof S]: ReturnType<S[K]> };
    };
  },
};

export function parse<T>(validator: Validator<T>, value: unknown, name = 'payload'): T {
  return validator(value, name);
}

// Validadores reutilizables
export const idV = v.int({ min: 1 });
export const idsV = v.array(idV, { max: 50_000 });
export const nameV = v.string({ min: 1, max: 120 });
export const tagV = v.string({ min: 1, max: 60 });
export const colorV: Validator<string> = (x, p) => {
  const s = v.string({ max: 9 })(x, p);
  if (!/^#[0-9a-fA-F]{6}$/.test(s)) fail(p, 'color #RRGGBB');
  return s;
};
