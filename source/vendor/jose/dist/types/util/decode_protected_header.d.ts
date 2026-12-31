import type * as t from '../types.d.ts';
export type ProtectedHeaderParameters = t.JWSHeaderParameters & t.JWEHeaderParameters;
export declare function decodeProtectedHeader(token: string | object): ProtectedHeaderParameters;
