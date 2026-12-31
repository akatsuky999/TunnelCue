import type * as t from '../types.d.ts';
export declare const customFetch: unique symbol;
export type FetchImplementation = (
url: string, 
options: {
    headers: Headers;
    method: 'GET';
    redirect: 'manual';
    signal: AbortSignal;
}) => Promise<Response>;
export declare const jwksCache: unique symbol;
export interface RemoteJWKSetOptions {
    timeoutDuration?: number;
    cooldownDuration?: number;
    cacheMaxAge?: number | typeof Infinity;
    headers?: Record<string, string>;
    [jwksCache]?: JWKSCacheInput;
    [customFetch]?: FetchImplementation;
}
export interface ExportedJWKSCache {
    jwks: t.JSONWebKeySet;
    uat: number;
}
export type JWKSCacheInput = ExportedJWKSCache | Record<string, never>;
export interface RemoteJWKSet {
    (protectedHeader?: t.JWSHeaderParameters, token?: t.FlattenedJWSInput): Promise<t.CryptoKey>;
    readonly coolingDown: boolean;
    readonly fresh: boolean;
    readonly reloading: boolean;
    reload: () => Promise<void>;
    jwks: () => t.JSONWebKeySet | undefined;
}
export declare function createRemoteJWKSet(url: URL, options?: RemoteJWKSetOptions): RemoteJWKSet;
