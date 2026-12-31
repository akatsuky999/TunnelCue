import type * as t from '../types.d.ts';
export interface LocalJWKSet {
    (protectedHeader?: t.JWSHeaderParameters, token?: t.FlattenedJWSInput): Promise<t.CryptoKey>;
    jwks: () => t.JSONWebKeySet;
}
export declare function createLocalJWKSet(jwks: t.JSONWebKeySet): LocalJWKSet;
