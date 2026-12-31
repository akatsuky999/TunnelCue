export type JWSAlgorithm =
  | 'HS256'
  | 'HS384'
  | 'HS512'
  | 'RS256'
  | 'RS384'
  | 'RS512'
  | 'PS256'
  | 'PS384'
  | 'PS512'
  | 'ES256'
  | 'ES384'
  | 'ES512'
  | 'EdDSA'
  | 'Ed25519'
  | 'ML-DSA-44'
  | 'ML-DSA-65'
  | 'ML-DSA-87'
  | (string & {})

export type JWEKeyManagementAlgorithm =
  | 'dir'
  | 'A128KW'
  | 'A192KW'
  | 'A256KW'
  | 'A128GCMKW'
  | 'A192GCMKW'
  | 'A256GCMKW'
  | 'ECDH-ES'
  | 'ECDH-ES+A128KW'
  | 'ECDH-ES+A192KW'
  | 'ECDH-ES+A256KW'
  | 'RSA-OAEP'
  | 'RSA-OAEP-256'
  | 'RSA-OAEP-384'
  | 'RSA-OAEP-512'
  | 'PBES2-HS256+A128KW'
  | 'PBES2-HS384+A192KW'
  | 'PBES2-HS512+A256KW'
  | (string & {})

export type JWEContentEncryptionAlgorithm =
  | 'A128CBC-HS256'
  | 'A192CBC-HS384'
  | 'A256CBC-HS512'
  | 'A128GCM'
  | 'A192GCM'
  | 'A256GCM'
  | (string & {})

export type JWKKeyType = 'EC' | 'RSA' | 'OKP' | 'AKP' | 'oct' | (string & {})

export type JWKParameters = {
  kty?: JWKKeyType
  alg?: JWSAlgorithm | JWEKeyManagementAlgorithm | JWEContentEncryptionAlgorithm
  key_ops?: string[]
  ext?: boolean

  use?: 'sig' | 'enc' | (string & {})
  x5c?: string[]
  x5t?: string
  'x5t#S256'?: string
  x5u?: string

  kid?: string
}

export interface JWK_OKP_Public extends JWKParameters {
  crv: string
  x: string
}

export interface JWK_OKP_Private extends JWK_OKP_Public {
  d: string
}

export interface JWK_AKP_Public extends JWKParameters {
  alg: string

  pub: string
}

export interface JWK_AKP_Private extends JWK_AKP_Public {
  priv: string
}

export interface JWK_EC_Public extends JWKParameters {
  crv: string
  x: string
  y: string
}

export interface JWK_EC_Private extends JWK_EC_Public {
  d: string
}

export interface JWK_RSA_Public extends JWKParameters {
  e: string
  n: string
}

export interface JWK_RSA_Private extends JWK_RSA_Public {
  d: string
  dp: string
  dq: string
  p: string
  q: string
  qi: string
}

export interface JWK_oct extends JWKParameters {
  k: string
}

export type JWK = {
  kty?: JWKKeyType
  alg?: JWSAlgorithm | JWEKeyManagementAlgorithm | JWEContentEncryptionAlgorithm
  key_ops?: string[]
  ext?: boolean

  use?: 'sig' | 'enc' | (string & {})
  x5c?: string[]
  x5t?: string
  'x5t#S256'?: string
  x5u?: string

  kid?: string
  crv?: string
  d?: string
  dp?: string
  dq?: string
  e?: string
  k?: string
  n?: string
  p?: string
  q?: string
  qi?: string
  x?: string
  y?: string

  pub?: string

  priv?: string
  oth?: Array<{
    d?: string
    r?: string
    t?: string
  }>
}

export type AnyJWK =
  | (JWK_EC_Private & { kty: 'EC' })
  | (JWK_EC_Public & { kty: 'EC' })
  | (JWK_RSA_Private & { kty: 'RSA' })
  | (JWK_RSA_Public & { kty: 'RSA' })
  | (JWK_OKP_Private & { kty: 'OKP' })
  | (JWK_OKP_Public & { kty: 'OKP' })
  | (JWK_AKP_Private & { kty: 'AKP' })
  | (JWK_AKP_Public & { kty: 'AKP' })
  | (JWK_oct & { kty: 'oct' })

export type KeyInput = CryptoKey | KeyObject | JWK | Uint8Array

export interface GetKeyFunction<IProtectedHeader, IToken, KeyTypes extends KeyInput = KeyInput> {
  (protectedHeader: IProtectedHeader, token: IToken): Promise<KeyTypes> | KeyTypes
}

export interface FlattenedJWSInput {
  header?: JWSHeaderParameters

  payload: string | Uint8Array

  protected?: string

  signature: string
}

export interface GeneralJWSInput {
  payload: string | Uint8Array

  signatures: Omit<FlattenedJWSInput, 'payload'>[]
}

export interface FlattenedJWS extends Partial<FlattenedJWSInput> {
  payload: string
  signature: string
}

export interface GeneralJWS {
  payload: string
  signatures: Omit<FlattenedJWSInput, 'payload'>[]
}

export interface JoseHeaderParameters {
  kid?: string

  x5t?: string

  x5c?: string[]

  x5u?: string

  jku?: string

  jwk?: Omit<JWK, 'd' | 'dp' | 'dq' | 'k' | 'p' | 'q' | 'qi' | 'priv' | 'oth'>

  typ?: string

  cty?: string
}

export interface JWSHeaderParameters extends JoseHeaderParameters {
  alg?: JWSAlgorithm

  b64?: boolean

  crit?: string[]

  [propName: string]: unknown
}

export interface JWEKeyManagementHeaderParameters {
  apu?: Uint8Array

  apv?: Uint8Array

  p2c?: number

  p2s?: Uint8Array
  iv?: Uint8Array
  epk?: CryptoKey | KeyObject
}

export interface FlattenedJWE {
  aad?: string

  ciphertext: string

  encrypted_key?: string

  header?: JWEHeaderParameters

  iv?: string

  protected?: string

  tag?: string

  unprotected?: JWEHeaderParameters
}

export interface GeneralJWE extends Omit<FlattenedJWE, 'encrypted_key' | 'header'> {
  recipients: Pick<FlattenedJWE, 'encrypted_key' | 'header'>[]
}

export interface JWEHeaderParameters extends JoseHeaderParameters {
  alg?: JWEKeyManagementAlgorithm

  enc?: JWEContentEncryptionAlgorithm

  crit?: string[]

  zip?: 'DEF' | (string & {})

  [propName: string]: unknown
}

export interface CritOption {
  crit?: {
    [propName: string]: boolean
  }
}

export interface DecryptOptions extends CritOption {
  keyManagementAlgorithms?: JWEKeyManagementAlgorithm[]

  contentEncryptionAlgorithms?: JWEContentEncryptionAlgorithm[]

  maxPBES2Count?: number

  maxDecompressedLength?: number
}

export interface EncryptOptions extends CritOption {}

export interface JWTClaimVerificationOptions {
  audience?: string | string[]

  clockTolerance?: string | number

  issuer?: string | string[]

  maxTokenAge?: string | number

  subject?: string

  typ?: string

  currentDate?: Date

  requiredClaims?: string[]
}

export interface VerifyOptions extends CritOption {
  algorithms?: JWSAlgorithm[]
}

export interface SignOptions extends CritOption {}

export interface JWTPayload {
  iss?: string

  sub?: string

  aud?: string | string[]

  jti?: string

  nbf?: number

  exp?: number

  iat?: number

  [propName: string]: unknown
}

export interface FlattenedDecryptResult {
  additionalAuthenticatedData?: Uint8Array

  plaintext: Uint8Array

  protectedHeader?: JWEHeaderParameters

  sharedUnprotectedHeader?: JWEHeaderParameters

  unprotectedHeader?: JWEHeaderParameters
}

export interface GeneralDecryptResult extends FlattenedDecryptResult {}

export interface CompactDecryptResult {
  plaintext: Uint8Array

  protectedHeader: CompactJWEHeaderParameters
}

export interface FlattenedVerifyResult {
  payload: Uint8Array

  protectedHeader?: JWSHeaderParameters

  unprotectedHeader?: JWSHeaderParameters
}

export interface GeneralVerifyResult extends FlattenedVerifyResult {}

export interface CompactVerifyResult {
  payload: Uint8Array

  protectedHeader: CompactJWSHeaderParameters
}

export type InferredJWTResult<Result, Payload> = Omit<Result, 'payload'> & {
  payload: Payload & JWTPayload
}

export interface JWTVerifyResult<PayloadType = JWTPayload> {
  payload: PayloadType &
    JWTPayload &
    ([PayloadType] extends [object] ? unknown : unknown extends PayloadType ? unknown : never)

  protectedHeader: JWTHeaderParameters
}

export interface JWTDecryptResult<PayloadType = JWTPayload> {
  payload: PayloadType &
    JWTPayload &
    ([PayloadType] extends [object] ? unknown : unknown extends PayloadType ? unknown : never)

  protectedHeader: CompactJWEHeaderParameters
}

export interface ResolvedKey<KeyType extends CryptoKey | Uint8Array = CryptoKey | Uint8Array> {
  key: KeyType
}

export interface CompactJWSHeaderParameters extends JWSHeaderParameters {
  alg: JWSAlgorithm
}

export interface JWTHeaderParameters extends CompactJWSHeaderParameters {
  b64?: boolean
}

export interface CompactJWEHeaderParameters extends JWEHeaderParameters {
  alg: JWEKeyManagementAlgorithm
  enc: JWEContentEncryptionAlgorithm
}

export interface JSONWebKeySet {
  keys: JWK[]
}

export interface KeyObject {
  type: string
}

export type CryptoKey = typeof globalThis extends {
  crypto: { subtle: { generateKey(...args: any[]): Promise<infer R> } }
}
  ? Extract<R, { type: string }>
  : CryptoKeyStructuralFallback

export interface CryptoKeyStructuralFallback {
  readonly algorithm: { name: string }
  readonly extractable: boolean
  readonly type: string
  readonly usages: string[]
}

export interface ProduceJWT {
  setIssuer(issuer: string): this

  setSubject(subject: string): this

  setAudience(audience: string | string[]): this

  setJti(jwtId: string): this

  setNotBefore(input: number | string | Date): this

  setExpirationTime(input: number | string | Date): this

  setIssuedAt(input?: number | string | Date): this
}
