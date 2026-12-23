/**
 * The shape of a translation: the same keys as the English namespace, every
 * value a string. A Turkish file typed with it fails to compile when a key
 * is missing or extra.
 */
export type Messages<T> = { [K in keyof T]: T[K] extends string ? string : Messages<T[K]> };
