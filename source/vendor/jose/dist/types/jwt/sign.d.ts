import type * as t from '../types.d.ts';
declare const SignJWT_base: new (payload?: t.JWTPayload) => t.ProduceJWT;
export declare class SignJWT extends SignJWT_base {
    #private;
    setProtectedHeader(protectedHeader: t.JWTHeaderParameters): this;
    sign(key: t.KeyInput, options?: t.SignOptions): Promise<string>;
}
export {};
