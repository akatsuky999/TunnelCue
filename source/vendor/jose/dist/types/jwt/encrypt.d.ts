import type * as t from '../types.d.ts';
declare const EncryptJWT_base: new (payload?: t.JWTPayload) => t.ProduceJWT;
export declare class EncryptJWT extends EncryptJWT_base {
    #private;
    setProtectedHeader(protectedHeader: t.CompactJWEHeaderParameters): this;
    setKeyManagementParameters(parameters: t.JWEKeyManagementHeaderParameters): this;
    setContentEncryptionKey(cek: Uint8Array): this;
    setInitializationVector(iv: Uint8Array): this;
    replicateIssuerAsHeader(): this;
    replicateSubjectAsHeader(): this;
    replicateAudienceAsHeader(): this;
    encrypt(key: t.KeyInput, options?: t.EncryptOptions): Promise<string>;
}
export {};
