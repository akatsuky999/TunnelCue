import type * as t from '../types.d.ts';
export type JOSEErrorCode = 'ERR_JOSE_ALG_NOT_ALLOWED' | 'ERR_JOSE_GENERIC' | 'ERR_JOSE_NOT_SUPPORTED' | 'ERR_JWE_DECRYPTION_FAILED' | 'ERR_JWE_INVALID' | 'ERR_JWK_INVALID' | 'ERR_JWKS_INVALID' | 'ERR_JWKS_MULTIPLE_MATCHING_KEYS' | 'ERR_JWKS_NO_MATCHING_KEY' | 'ERR_JWKS_TIMEOUT' | 'ERR_JWS_INVALID' | 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED' | 'ERR_JWT_CLAIM_VALIDATION_FAILED' | 'ERR_JWT_EXPIRED' | 'ERR_JWT_INVALID';
export interface JWTClaimValidationFailure {
    claim: string;
    reason: JWTClaimValidationReason;
    payload: t.JWTPayload;
}
export type JWTClaimValidationReason = 'check_failed' | 'invalid' | 'mismatch' | 'missing' | 'unspecified' | (string & {});
export declare class JOSEError extends Error {
    static code: JOSEErrorCode | (string & {});
    code: JOSEErrorCode | (string & {});
    constructor(message?: string, options?: {
        cause?: unknown;
    });
}
export declare class JWTClaimValidationFailed extends JOSEError implements JWTClaimValidationFailure {
    static code: JOSEErrorCode | (string & {});
    code: JOSEErrorCode | (string & {});
    cause: JWTClaimValidationFailure;
    claim: string;
    reason: JWTClaimValidationReason;
    payload: t.JWTPayload;
    constructor(message: string, payload: t.JWTPayload, claim?: string, reason?: JWTClaimValidationReason);
}
export declare class JWTExpired extends JOSEError implements JWTClaimValidationFailure {
    static code: JOSEErrorCode | (string & {});
    code: JOSEErrorCode | (string & {});
    cause: JWTClaimValidationFailure;
    claim: string;
    reason: JWTClaimValidationReason;
    payload: t.JWTPayload;
    constructor(message: string, payload: t.JWTPayload, claim?: string, reason?: JWTClaimValidationReason);
}
export declare class JOSEAlgNotAllowed extends JOSEError {
    static code: JOSEErrorCode | (string & {});
    code: JOSEErrorCode | (string & {});
}
export declare class JOSENotSupported extends JOSEError {
    static code: JOSEErrorCode | (string & {});
    code: JOSEErrorCode | (string & {});
}
export declare class JWEDecryptionFailed extends JOSEError {
    static code: JOSEErrorCode | (string & {});
    code: JOSEErrorCode | (string & {});
    constructor(message?: string, options?: {
        cause?: unknown;
    });
}
export declare class JWEInvalid extends JOSEError {
    static code: JOSEErrorCode | (string & {});
    code: JOSEErrorCode | (string & {});
}
export declare class JWSInvalid extends JOSEError {
    static code: JOSEErrorCode | (string & {});
    code: JOSEErrorCode | (string & {});
}
export declare class JWTInvalid extends JOSEError {
    static code: JOSEErrorCode | (string & {});
    code: JOSEErrorCode | (string & {});
}
export declare class JWKInvalid extends JOSEError {
    static code: JOSEErrorCode | (string & {});
    code: JOSEErrorCode | (string & {});
}
export declare class JWKSInvalid extends JOSEError {
    static code: JOSEErrorCode | (string & {});
    code: JOSEErrorCode | (string & {});
}
export declare class JWKSNoMatchingKey extends JOSEError {
    static code: JOSEErrorCode | (string & {});
    code: JOSEErrorCode | (string & {});
    constructor(message?: string, options?: {
        cause?: unknown;
    });
}
export declare class JWKSMultipleMatchingKeys extends JOSEError {
    [Symbol.asyncIterator]: () => AsyncIterableIterator<t.CryptoKey>;
    static code: JOSEErrorCode | (string & {});
    code: JOSEErrorCode | (string & {});
    constructor(message?: string, options?: {
        cause?: unknown;
    });
}
export declare class JWKSTimeout extends JOSEError {
    static code: JOSEErrorCode | (string & {});
    code: JOSEErrorCode | (string & {});
    constructor(message?: string, options?: {
        cause?: unknown;
    });
}
export declare class JWSSignatureVerificationFailed extends JOSEError {
    static code: JOSEErrorCode | (string & {});
    code: JOSEErrorCode | (string & {});
    constructor(message?: string, options?: {
        cause?: unknown;
    });
}
export type JWTClaimValidationError = JWTClaimValidationFailed | JWTExpired;
export type AnyJOSEError = (JOSEAlgNotAllowed & {
    code: 'ERR_JOSE_ALG_NOT_ALLOWED';
}) | (JOSENotSupported & {
    code: 'ERR_JOSE_NOT_SUPPORTED';
}) | (JWEDecryptionFailed & {
    code: 'ERR_JWE_DECRYPTION_FAILED';
}) | (JWEInvalid & {
    code: 'ERR_JWE_INVALID';
}) | (JWKInvalid & {
    code: 'ERR_JWK_INVALID';
}) | (JWKSInvalid & {
    code: 'ERR_JWKS_INVALID';
}) | (JWKSMultipleMatchingKeys & {
    code: 'ERR_JWKS_MULTIPLE_MATCHING_KEYS';
}) | (JWKSNoMatchingKey & {
    code: 'ERR_JWKS_NO_MATCHING_KEY';
}) | (JWKSTimeout & {
    code: 'ERR_JWKS_TIMEOUT';
}) | (JWSInvalid & {
    code: 'ERR_JWS_INVALID';
}) | (JWSSignatureVerificationFailed & {
    code: 'ERR_JWS_SIGNATURE_VERIFICATION_FAILED';
}) | (JWTClaimValidationFailed & {
    code: 'ERR_JWT_CLAIM_VALIDATION_FAILED';
}) | (JWTExpired & {
    code: 'ERR_JWT_EXPIRED';
}) | (JWTInvalid & {
    code: 'ERR_JWT_INVALID';
});
