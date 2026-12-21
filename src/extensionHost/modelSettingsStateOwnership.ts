export type StateOwnershipField<State, Key extends keyof State> = {
  read: () => State[Key];
  write?: (value: State[Key]) => void;
  adopt?: (externalValue: State[Key], cloneOperationValue: () => State[Key]) => void;
};

export type StateOwnershipFields<State, Key extends keyof State & string> = {
  [K in Key]: StateOwnershipField<State, K>;
};

export type StateOwnershipKeys<Key extends string> =
  | readonly Key[]
  | ((...args: any[]) => readonly Key[]);

export type StateOwnershipCoordinatorOptions<State, Key extends keyof State & string> = {
  fields: StateOwnershipFields<State, Key>;
  getOwnedState: () => State;
  clone?: <T>(value: T) => T;
  equals?: (left: unknown, right: unknown) => boolean;
};

type StateSnapshot<State, Key extends keyof State> = Pick<State, Key>;

function cloneStateValue<T>(value: T): T {
  if (!value || typeof value !== "object") return value;
  try { return structuredClone(value); } catch {
    try { return JSON.parse(JSON.stringify(value)) as T; } catch { return value; }
  }
}

function sameStateValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
  try { return JSON.stringify(left) === JSON.stringify(right); } catch { return false; }
}

export function createKeyedStateOwnershipCoordinator<State, Key extends keyof State & string>(
  options: StateOwnershipCoordinatorOptions<State, Key>,
) {
  const stateLocks = new Map<Key, Promise<void>>();
  const clone = options.clone ?? cloneStateValue;
  const equals = options.equals ?? sameStateValue;

  function capture(keys: readonly Key[]): StateSnapshot<State, Key> {
    const snapshot = {} as StateSnapshot<State, Key>;
    for (const key of keys) {
      const externalValue = options.fields[key].read();
      // Capture an independent comparison baseline before the field adopts its operation value.
      // Fields retaining external identity can skip the operation clone.
      const beforeValue = clone(externalValue);
      options.fields[key].adopt?.(externalValue, () => clone(externalValue));
      snapshot[key] = beforeValue;
    }
    return snapshot;
  }

  function commit(keys: readonly Key[], before: StateSnapshot<State, Key>): void {
    const after = options.getOwnedState();
    for (const key of keys) {
      if (equals(before[key], after[key])) continue;
      const field = options.fields[key];
      if (field.write && equals(field.read(), before[key])) field.write(after[key]);
    }
  }

  function withLocks<T>(keys: readonly Key[], operation: () => T | Promise<T>): Promise<T> {
    const orderedKeys = [...new Set(keys)].sort();
    const previous = orderedKeys
      .map((key) => stateLocks.get(key))
      .filter((lock): lock is Promise<void> => Boolean(lock));
    let release!: () => void;
    const ownLock = new Promise<void>((resolve) => { release = resolve; });
    for (const key of orderedKeys) stateLocks.set(key, ownLock);
    const finish = () => {
      for (const key of orderedKeys) if (stateLocks.get(key) === ownLock) stateLocks.delete(key);
      release();
    };
    if (previous.length === 0) {
      try { return Promise.resolve(operation()).finally(finish); }
      catch (error) { finish(); return Promise.reject(error); }
    }
    return Promise.all(previous).then(operation).finally(finish);
  }

  function wrap<T extends (...args: any[]) => any>(fn: T, ownership: StateOwnershipKeys<Key> = []): T {
    const invoke = (...args: Parameters<T>): ReturnType<T> => {
      const keys = typeof ownership === "function" ? ownership(...args) : ownership;
      const before = capture(keys);
      const result = fn(...args);
      if (result && typeof (result as unknown as Promise<unknown>).then === "function") {
        return (result as unknown as Promise<unknown>).then(
          (value) => { commit(keys, before); return value; },
          (error) => { commit(keys, before); throw error; },
        ) as ReturnType<T>;
      }
      commit(keys, before);
      return result;
    };
    if (fn.constructor.name !== "AsyncFunction") return invoke as T;
    return ((...args: Parameters<T>) => {
      const keys = typeof ownership === "function" ? ownership(...args) : ownership;
      return withLocks(keys, () => invoke(...args));
    }) as T;
  }

  return { wrap };
}
