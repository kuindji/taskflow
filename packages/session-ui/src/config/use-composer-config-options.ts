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
const inFlightFetches = new Map<string, Promise<FetchAgentModelsResult>>();

function cacheKeyOf(
    backendId: string,
    agentType: SdkAgentType,
    projectId?: string,
    account?: string,
): string {
    return `${backendId}\0${agentType}\0${projectId ?? ""}\0${account ?? ""}`;
}

export function clearAgentModelsCache(): void {
    modelsCache.clear();
    inFlightFetches.clear();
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

        let promise = inFlightFetches.get(key);
        if (!promise) {
            promise = fetchAgentModels(transport, agentType, { projectId, account }).finally(() => {
                if (inFlightFetches.get(key) === promise) {
                    inFlightFetches.delete(key);
                }
            });
            inFlightFetches.set(key, promise);
        }

        void promise.then((result) => {
            if (result.ok) {
                modelsCache.set(key, result);
            }
            if (cancelled) return;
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
        };
    }, [enabled, key, transport, agentType, projectId, account, retryNonce]);

    const retryModels = useCallback(() => {
        if (!key) return;
        modelsCache.delete(key);
        inFlightFetches.delete(key);
        setErrorKey((prev) => (prev === key ? null : prev));
        setRetryNonce((n) => n + 1);
    }, [key, setErrorKey, setRetryNonce]);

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
