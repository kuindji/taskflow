// The certificate library needs it, and before its own import.
import "reflect-metadata";
import { decodeCBOR, decodePartialCBOR, type CBORType } from "@levischuck/tiny-cbor";
import { BasicConstraintsExtension, X509Certificate } from "@peculiar/x509";
import type { PushAddress } from "@taskflow/shared/push-relay";
import { concatBytes, fromBase64, utf8, type Bytes } from "./bytes";

/** https://www.apple.com/certificateauthority/Apple_App_Attestation_Root_CA.pem */
export const APPLE_ROOT = `-----BEGIN CERTIFICATE-----
MIICITCCAaegAwIBAgIQC/O+DvHN0uD7jG5yH2IXmDAKBggqhkjOPQQDAzBSMSYw
JAYDVQQDDB1BcHBsZSBBcHAgQXR0ZXN0YXRpb24gUm9vdCBDQTETMBEGA1UECgwK
QXBwbGUgSW5jLjETMBEGA1UECAwKQ2FsaWZvcm5pYTAeFw0yMDAzMTgxODMyNTNa
Fw00NTAzMTUwMDAwMDBaMFIxJjAkBgNVBAMMHUFwcGxlIEFwcCBBdHRlc3RhdGlv
biBSb290IENBMRMwEQYDVQQKDApBcHBsZSBJbmMuMRMwEQYDVQQIDApDYWxpZm9y
bmlhMHYwEAYHKoZIzj0CAQYFK4EEACIDYgAERTHhmLW07ATaFQIEVwTtT4dyctdh
NbJhFs/Ii2FdCgAHGbpphY3+d8qjuDngIN3WVhQUBHAoMeQ/cLiP1sOUtgjqK9au
Yen1mMEvRq9Sk3Jm5X8U62H+xTD3FE9TgS41o0IwQDAPBgNVHRMBAf8EBTADAQH/
MB0GA1UdDgQWBBSskRBTM72+aEH/pwyp5frq5eWKoTAOBgNVHQ8BAf8EBAMCAQYw
CgYIKoZIzj0EAwMDaAAwZQIwQgFGnByvsiVbpTKwSga0kP0e8EeDS4+sQmTvb7vn
53O5+FRXgeLhpJ06ysC5PrOyAjEAp5U4xDgEgllF7En3VcE3iexZZtKeYnpqtijV
oyFraWVIyd/dganmrduC1bmTBGwD
-----END CERTIFICATE-----`;

const NONCE_EXTENSION = "1.2.840.113635.100.8.2";
/** DER for SEQUENCE { [1] { OCTET STRING of 32 bytes } }, up to the string itself. */
const NONCE_EXTENSION_START = new Uint8Array([0x30, 0x24, 0xa1, 0x22, 0x04, 0x20]);
const CATEGORY_EXTENSION = "apple_validation_category_01";

/** Where the parts of the authenticator data start. */
const COUNTER_OFFSET = 33;
const MARKER_OFFSET = 37;
const CREDENTIAL_LENGTH_OFFSET = 53;
const CREDENTIAL_OFFSET = 55;

/** What Apple writes for each kind of build. */
const BUILDS: Record<PushAddress["environment"], { markers: string[]; categories: number[] }> = {
    // TestFlight and App Store.
    production: { markers: ["appattest\0\0\0\0\0\0\0"], categories: [2, 4] },
    // Signed for development. Apple's pages name one marker each.
    development: { markers: ["appattestdevelop", "appattestsandbox"], categories: [3] },
};

/** The message says why a proof was refused. For the log, not for the sender. */
export class AttestationError extends Error {}

interface ProofInput {
    /** Base64 */
    attestation: string;
    /** Base64 */
    keyId: string;
    /** Team ID, a dot, bundle ID. */
    appId: string;
    /** In ms. */
    now: number;
    /** PEM. Apple's, unless a test gives its own. */
    root?: string;
}

export interface AttestationInput extends ProofInput {
    clientData: string;
    environment: PushAddress["environment"];
}

interface AttestedBuild {
    marker: string;
    /** How the app was distributed. Null from older iOS versions. */
    category: number | null;
}

interface AttestationObject {
    leaf: X509Certificate;
    intermediate: X509Certificate;
    authData: Bytes;
}

async function sha256(bytes: Bytes): Promise<Bytes> {
    return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

function areEqual(a: Uint8Array, b: Uint8Array): boolean {
    return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

function parseAttestation(bytes: Bytes): AttestationObject {
    const refused = new AttestationError("not an App Attest proof");
    const value = decodeCBOR(bytes);
    if (!(value instanceof Map) || value.get("fmt") !== "apple-appattest") throw refused;
    const statement = value.get("attStmt");
    const authData = value.get("authData");
    if (!(statement instanceof Map) || !(authData instanceof Uint8Array)) throw refused;
    const certificates = statement.get("x5c");
    if (!Array.isArray(certificates) || certificates.length !== 2) throw refused;
    const [leaf, intermediate] = certificates;
    if (!(leaf instanceof Uint8Array) || !(intermediate instanceof Uint8Array)) throw refused;
    return {
        leaf: new X509Certificate(new Uint8Array(leaf)),
        intermediate: new X509Certificate(new Uint8Array(intermediate)),
        authData: new Uint8Array(authData),
    };
}

async function checkCertificate(
    certificate: X509Certificate,
    issuer: X509Certificate,
    now: number,
): Promise<void> {
    // Checks the certificate's dates too.
    const { publicKey } = issuer;
    if (!(await certificate.verify({ publicKey, date: new Date(now) }))) {
        throw new AttestationError("untrusted certificate");
    }
}

/** From the root down, so no key is used before it is trusted. */
async function checkCertificates(
    { leaf, intermediate }: AttestationObject,
    root: X509Certificate,
    now: number,
): Promise<void> {
    await checkCertificate(root, root, now);
    await checkCertificate(intermediate, root, now);
    if (!intermediate.getExtension(BasicConstraintsExtension)?.ca) {
        throw new AttestationError("intermediate is no CA");
    }
    await checkCertificate(leaf, intermediate, now);
}

/** SHA-256 of the certificate's key as an uncompressed point, which is what Apple calls key ID. */
async function hashPublicKey(certificate: X509Certificate): Promise<Bytes> {
    const key = await certificate.publicKey.export({ name: "ECDSA", namedCurve: "P-256" }, [
        "verify",
    ]);
    return sha256(new Uint8Array(await crypto.subtle.exportKey("raw", key)));
}

/** What follows the credential ID: the public key, then the extensions newer iOS versions add. */
function readExtensions(authData: Bytes, offset: number): Map<string | number, CBORType> {
    const [key, keyLength] = decodePartialCBOR(authData, offset);
    const rest = authData.slice(offset + keyLength);
    // The flags don't announce the extensions, so only the length tells.
    const extensions = rest.length > 0 ? decodePartialCBOR(rest, 0) : null;
    if (
        !(key instanceof Map) ||
        (extensions && (!(extensions[0] instanceof Map) || extensions[1] !== rest.length))
    ) {
        throw new AttestationError("unreadable authenticator data");
    }
    return extensions?.[0] instanceof Map ? extensions[0] : new Map<string, CBORType>();
}

/** A little-endian 32-bit number in a byte string. */
function readCategory(extensions: Map<string | number, CBORType>): number | null {
    if (!extensions.has(CATEGORY_EXTENSION)) return null;
    const value = extensions.get(CATEGORY_EXTENSION);
    if (!(value instanceof Uint8Array) || value.length !== 4) {
        throw new AttestationError("unreadable authenticator data");
    }
    return new DataView(value.buffer, value.byteOffset, 4).getUint32(0, true);
}

async function readProof(
    input: ProofInput & { clientDataHash: Bytes },
    root: X509Certificate,
): Promise<AttestedBuild> {
    const bytes = fromBase64(input.attestation);
    const keyId = fromBase64(input.keyId);
    if (!bytes || !keyId) throw new AttestationError("not base64");
    const proof = parseAttestation(bytes);
    await checkCertificates(proof, root, input.now);
    const { leaf, authData } = proof;

    const nonce = await sha256(concatBytes(authData, input.clientDataHash));
    const attested = leaf.getExtension(NONCE_EXTENSION)?.value ?? new ArrayBuffer();
    // The whole value has to match, so there is nothing to parse.
    if (!areEqual(new Uint8Array(attested), concatBytes(NONCE_EXTENSION_START, nonce))) {
        throw new AttestationError("made for another request");
    }
    if (!areEqual(await hashPublicKey(leaf), keyId)) throw new AttestationError("another key");

    if (!areEqual(authData.subarray(0, 32), await sha256(utf8(input.appId)))) {
        throw new AttestationError("another app");
    }
    const view = new DataView(authData.buffer);
    if (view.getUint32(COUNTER_OFFSET) !== 0) throw new AttestationError("key already used");
    const credentialEnd = CREDENTIAL_OFFSET + view.getUint16(CREDENTIAL_LENGTH_OFFSET);
    if (!areEqual(authData.subarray(CREDENTIAL_OFFSET, credentialEnd), keyId)) {
        throw new AttestationError("another credential");
    }
    const marker = authData.subarray(MARKER_OFFSET, CREDENTIAL_LENGTH_OFFSET);
    return {
        marker: String.fromCharCode(...marker),
        category: readCategory(readExtensions(authData, credentialEnd)),
    };
}

/**
 * Checks that Apple vouches for this key, app and hash, and says which kind of build it was. Whether
 * that kind is welcome is up to the caller. Apart from `verifyAttestation` only for Apple's example.
 */
export async function readAttestation(
    input: ProofInput & { clientDataHash: Bytes },
): Promise<AttestedBuild> {
    const root = new X509Certificate(input.root ?? APPLE_ROOT);
    try {
        return await readProof(input, root);
    } catch (error) {
        if (error instanceof AttestationError) throw error;
        throw new AttestationError("unreadable proof", { cause: error });
    }
}

/** Resolves when Apple vouches for this key, app and text; otherwise throws `AttestationError`. */
export async function verifyAttestation(input: AttestationInput): Promise<void> {
    const { clientData, environment, ...proof } = input;
    const clientDataHash = await sha256(utf8(clientData));
    const { marker, category } = await readAttestation({ ...proof, clientDataHash });
    const { markers, categories } = BUILDS[environment];
    if (!markers.includes(marker)) throw new AttestationError("another environment");
    if (category !== null && !categories.includes(category)) {
        throw new AttestationError("another kind of build");
    }
}
