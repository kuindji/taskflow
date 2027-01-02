import { useCallback, useEffect, useMemo, useState } from "react";
import type { SdkAgentType } from "@taskflow/shared";
import type { SdkComposerConfigOptions, SdkTransport } from "../types";
import {
    agentNeedsDynamicModels,
    buildComposerConfigOptions,
    fetchAgentModels,
    type FetchAgentModelsResult,
} from "./agent-options";

const modelsCache = new Map<string, FetchAgentModelsResult>();
const inFlightFetches = new Map<
    string,
    { promise: Promise<FetchAgentModelsResult>; epoch: number; keyToken: number }
>();
const keyTokens = new Map<string, number>();
let cacheEpoch = 0;

function bumpKeyToken(key: string): number {
    const next = (keyTokens.get(key) ?? 0) + 1;
    keyTokens.set(key, next);
    return next;
}

function cacheKeyOf(
    backendId: string,
    agentType: SdkAgentType,
    projectId?: string,
    account?: string,
): string {
    return `${backendId}\0${agentType}\0${projectId ?? ""}\0${account ?? ""}`;
}

export function clearAgentModelsCache(): void {
    cacheEpoch += 1;
    modelsCache.clear();
    inFlightFetches.clear();
    keyTokens.clear();
}

export interface UseSdkComposerConfigOptionsInput {
    backendId: string | null | undefined;
    transport: SdkTransport | null | undefined;
    agentType: SdkAgentType | undefined;
    currentModel?: string;
    projectId?: string;
    account?: string;
    /** Fetch dynamic model lists only when true (e.g. when the session options menu is open). */
    enabled: boolean;
}

export interface UseSdkComposerConfigOptionsResult {
    configOptions: SdkComposerConfigOptions | undefined;
    modelsLoading: boolean;
    modelsError: boolean;
    retryModels: () => void;
}

export function useSdkComposerConfigOptions({
    backendId,
    transport,
    agentType,
    currentModel,
    projectId,
    account,
    enabled,
}: UseSdkComposerConfigOptionsInput): UseSdkComposerConfigOptionsResult {
    const needsFetch = agentNeedsDynamicModels(agentType);
    const key =
        needsFetch && backendId && agentType
            ? cacheKeyOf(backendId, agentType, projectId, account)
            : null;

    const [fetchedByKey, setFetchedByKey] = useState<Record<string, FetchAgentModelsResult>>({});
    const [loadingKey, setLoadingKey] = useState<string | null>(null);
    const [errorKey, setErrorKey] = useState<string | null>(null);
    const [retryNonce, setRetryNonce] = useState(0);

    const cachedResult = key ? (modelsCache.get(key) ?? fetchedByKey[key]) : undefined;

    useEffect(() => {
        if (!enabled || !key || !transport || !agentType) return undefined;
        if (modelsCache.has(key)) return undefined;

        let cancelled = false;
        setLoadingKey(key);
        setErrorKey((prev) => (prev === key ? null : prev));

        let entry = inFlightFetches.get(key);
        if (!entry) {
            const epoch = cacheEpoch;
            const keyToken = keyTokens.get(key) ?? 0;
            const promise = fetchAgentModels(transport, agentType, { projectId, account }).finally(
                () => {
                    if (inFlightFetches.get(key)?.promise === promise) {
                        inFlightFetches.delete(key);
                    }
                },
            );
            entry = { promise, epoch, keyToken };
            inFlightFetches.set(key, entry);
        }

        const { promise, epoch, keyToken } = entry;
        void promise.then((result) => {
            const isFresh = epoch === cacheEpoch && (keyTokens.get(key) ?? 0) === keyToken;
            if (result.ok && isFresh) {
                modelsCache.set(key, result);
            }
            if (cancelled || !isFresh) return;
            setLoadingKey((prev) => (prev === key ? null : prev));
            if (result.ok) {
                setErrorKey((prev) => (prev === key ? null : prev));
                setFetchedByKey((prev) => ({ ...prev, [key]: result }));
            } else {
                setErrorKey(key);
            }
        });

        return () => {
            cancelled = true;
            setLoadingKey((prev) => (prev === key ? null : prev));
        };
    }, [enabled, key, transport, agentType, projectId, account, retryNonce]);

    const retryModels = useCallback(() => {
        if (!key) return;
        bumpKeyToken(key);
        modelsCache.delete(key);
        inFlightFetches.delete(key);
        setFetchedByKey((prev) => {
            if (!(key in prev)) return prev;
            const { [key]: _, ...rest } = prev;
            return rest;
        });
        setErrorKey((prev) => (prev === key ? null : prev));
        setRetryNonce((n) => n + 1);
    }, [key, setErrorKey, setFetchedByKey, setRetryNonce]);

    const configOptions = useMemo(
        () =>
            buildComposerConfigOptions(agentType, cachedResult?.models ?? [], {
                currentModel,
                effortsByModel: cachedResult?.effortsByModel,
            }),
        [agentType, cachedResult, currentModel],
    );

    return {
        configOptions,
        modelsLoading: key !== null && loadingKey === key && !cachedResult,
        modelsError: key !== null && errorKey === key && !cachedResult,
        retryModels,
    };
}
