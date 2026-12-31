import "reflect-metadata";
import { encodeCBOR, type CBORType } from "@levischuck/tiny-cbor";
import { BasicConstraintsExtension, Extension, X509CertificateGenerator } from "@peculiar/x509";
import type { PushAddress } from "@taskflow/shared/push-relay";
import { concatBytes, utf8, type Bytes } from "../src/bytes";

const DAY = 24 * 60 * 60_000;
const NONCE_EXTENSION = "1.2.840.113635.100.8.2";

export interface FakeAttestationOptions {
    appId: string;
    clientData: string;
    environment: PushAddress["environment"];
    now: number;
    /** Adds the extensions newer iOS versions send, with this category. */
    category?: number;
    format?: string;
    /** `leaf` leaves the intermediate out, `root` sends the root along. */
    certificates?: "leaf" | "root";
    /** The leaf is signed by a CA of the same name with another key. */
    foreignLeaf?: boolean;
    /** The others are still valid. */
    expired?: "leaf" | "intermediate" | "root";
    intermediateIsNoCa?: boolean;
    withoutNonce?: boolean;
    /** Runs before the certificate is made, so the proof is consistent but for this change. */
    changeAuthData?: (authData: Bytes) => Bytes;
}

export interface FakeAttestation {
    attestation: string;
    keyId: string;
    /** PEM */
    root: string;
}

/** Where the parts of `authData` start. */
export const AUTH_DATA = { counter: 33, aaguid: 37, credentialId: 55, publicKey: 87 } as const;

async function sha256(bytes: Bytes): Promise<Bytes> {
    return new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
}

function base64(bytes: Uint8Array): string {
    return Buffer.from(bytes).toString("base64");
}

function createKeys(namedCurve: "P-256" | "P-384"): Promise<CryptoKeyPair> {
    return crypto.subtle.generateKey({ name: "ECDSA", namedCurve }, true, ["sign", "verify"]);
}

/** The public key as COSE has it, then the extensions if there are any. */
function encodeKeyAndExtensions(point: Bytes, category: number | undefined): Bytes {
    const key = new Map<number, CBORType>([
        [1, 2],
        [3, -7],
        [-1, 1],
        [-2, point.slice(1, 33)],
        [-3, point.slice(33)],
    ]);
    if (category === undefined) return concatBytes(encodeCBOR(key));
    const extensions = new Map<string, CBORType>([
        ["apple_bundle_version_01", "1"],
        ["apple_validation_category_01", new Uint8Array([category, 0, 0, 0])],
    ]);
    return concatBytes(encodeCBOR(key), encodeCBOR(extensions));
}

/** A proof like the ones a phone gets from Apple, from a root made for it. */
export async function createFakeAttestation(
    options: FakeAttestationOptions,
): Promise<FakeAttestation> {
    const { now } = options;
    const [rootKeys, intermediateKeys, foreignKeys, leafKeys] = await Promise.all([
        createKeys("P-384"),
        createKeys("P-384"),
        createKeys("P-384"),
        createKeys("P-256"),
    ]);
    const datesOf = (certificate: "leaf" | "intermediate" | "root") => ({
        notBefore: new Date(now - DAY),
        notAfter: new Date(options.expired === certificate ? now - 1 : now + DAY),
    });
    const root = await X509CertificateGenerator.createSelfSigned({
        ...datesOf("root"),
        name: "CN=Fake root",
        keys: rootKeys,
        signingAlgorithm: { name: "ECDSA", hash: "SHA-384" },
        extensions: [new BasicConstraintsExtension(true, undefined, true)],
    });
    const intermediate = await X509CertificateGenerator.create({
        ...datesOf("intermediate"),
        subject: "CN=Fake intermediate",
        issuer: root.subject,
        publicKey: intermediateKeys.publicKey,
        signingKey: rootKeys.privateKey,
        signingAlgorithm: { name: "ECDSA", hash: "SHA-384" },
        extensions: [new BasicConstraintsExtension(!options.intermediateIsNoCa, undefined, true)],
    });

    const point = new Uint8Array(await crypto.subtle.exportKey("raw", leafKeys.publicKey));
    const keyId = await sha256(point);
    const marker =
        options.environment === "production" ? "appattest\0\0\0\0\0\0\0" : "appattestdevelop";
    const complete = concatBytes(
        await sha256(utf8(options.appId)),
        new Uint8Array([0x40]),
        new Uint8Array(4),
        utf8(marker),
        new Uint8Array([0, keyId.length]),
        keyId,
        encodeKeyAndExtensions(point, options.category),
    );
    const authData = options.changeAuthData?.(complete) ?? complete;
    const nonce = await sha256(concatBytes(authData, await sha256(utf8(options.clientData))));

    const leaf = await X509CertificateGenerator.create({
        ...datesOf("leaf"),
        subject: "CN=Fake leaf",
        issuer: intermediate.subject,
        publicKey: leafKeys.publicKey,
        signingKey: (options.foreignLeaf ? foreignKeys : intermediateKeys).privateKey,
        signingAlgorithm: { name: "ECDSA", hash: "SHA-256" },
        extensions: options.withoutNonce
            ? []
            : [
                  new Extension(
                      NONCE_EXTENSION,
                      false,
                      // SEQUENCE { [1] { OCTET STRING } }
                      concatBytes(new Uint8Array([0x30, 0x24, 0xa1, 0x22, 0x04, 0x20]), nonce),
                  ),
              ],
    });

    const certificates = [leaf, intermediate, root].slice(
        0,
        options.certificates === "leaf" ? 1 : options.certificates === "root" ? 3 : 2,
    );
    const statement = new Map<string, CBORType>([
        ["x5c", certificates.map((certificate) => new Uint8Array(certificate.rawData))],
        ["receipt", new Uint8Array(8)],
    ]);
    const attestation = new Map<string, CBORType>([
        ["fmt", options.format ?? "apple-appattest"],
        ["attStmt", statement],
        ["authData", authData],
    ]);
    return {
        attestation: base64(encodeCBOR(attestation)),
        keyId: base64(keyId),
        root: root.toString("pem"),
    };
}
