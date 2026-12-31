import {
    attestedText,
    type RelayTicketRequest,
    type RelayTicketResponse,
} from "@taskflow/shared/push-relay";
import { AttestationError, verifyAttestation } from "./attestation";
import { checkChallenge } from "./challenge";
import { hashToken, isBlocked, isServed } from "./device";
import type { Env, RelayDeps } from "./env";
import { deriveKeys, type RelayKeys } from "./secrets";
import { sealTicket, ticketIdFor } from "./ticket";

const RENEW_AFTER_MS = 30 * 24 * 60 * 60_000;

/** Null when the phone may have a ticket. */
async function findRefusal(
    request: RelayTicketRequest,
    keys: RelayKeys,
    env: Env,
    { now, attestationRoot }: RelayDeps,
): Promise<string | null> {
    const { challenge, attestation, keyId, bundleId, environment } = request;
    if (!(await checkChallenge(keys, challenge, now()))) return "old or foreign challenge";
    if (!isServed(env, request)) return "not this deployment's app";
    if (isBlocked(env, await hashToken(request.token))) return "blocked";
    try {
        await verifyAttestation({
            attestation,
            keyId,
            clientData: attestedText(challenge, request),
            appId: `${env.APNS_TEAM_ID.trim()}.${bundleId}`,
            environment,
            now: now(),
            root: attestationRoot,
        });
        return null;
    } catch (error) {
        // Not its cause, which may quote the proof.
        if (error instanceof AttestationError) return error.message;
        throw error;
    }
}

/** Null when refused. Only the log says why. */
export async function issueTicket(
    request: RelayTicketRequest,
    env: Env,
    deps: RelayDeps,
): Promise<RelayTicketResponse | null> {
    const keys = await deriveKeys(env.SEALING_SECRET, env.SEALING_SECRET_PREVIOUS);
    const refusal = await findRefusal(request, keys, env, deps);
    if (refusal) {
        console.warn(`Refused a ticket: ${refusal}`);
        return null;
    }
    const { challenge, token, bundleId, environment } = request;
    const issuedAt = deps.now();
    const id = await ticketIdFor(keys, challenge);
    return {
        ticket: await sealTicket(keys, { id, token, bundleId, environment, issuedAt }),
        renewAt: issuedAt + RENEW_AFTER_MS,
    };
}
