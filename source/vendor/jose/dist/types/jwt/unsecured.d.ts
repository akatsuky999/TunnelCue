import type * as t from '../types.d.ts';
export interface UnsecuredResult<PayloadType = t.JWTPayload> {
    payload: PayloadType & t.JWTPayload & ([PayloadType] extends [object] ? unknown : unknown extends PayloadType ? unknown : never);
    header: t.JWSHeaderParameters;
}
declare const UnsecuredJWT_base: new (payload?: t.JWTPayload) => t.ProduceJWT;
export declare class UnsecuredJWT extends UnsecuredJWT_base {
    private jwt;
    encode(): string;
    static decode<PayloadType, InferredPayloadType>(jwt: string, options?: t.JWTClaimVerificationOptions): t.InferredJWTResult<UnsecuredResult<unknown>, InferredPayloadType & ([PayloadType] extends [object] ? unknown : unknown extends PayloadType ? unknown : never)>;
    static decode<PayloadType = t.JWTPayload>(jwt: string, options?: t.JWTClaimVerificationOptions): UnsecuredResult<PayloadType>;
}
export {};
