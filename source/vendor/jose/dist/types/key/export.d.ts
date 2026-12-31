import type * as t from '../types.d.ts';
export declare function exportSPKI(key: t.CryptoKey | t.KeyObject): Promise<string>;
export declare function exportPKCS8(key: t.CryptoKey | t.KeyObject): Promise<string>;
export declare function exportJWK(key: t.CryptoKey | t.KeyObject | Uint8Array): Promise<t.JWK>;
