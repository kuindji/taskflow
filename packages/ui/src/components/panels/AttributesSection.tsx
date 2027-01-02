import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PenIcon } from "@/components/pen-icons/PenIcon";
import type { Attribute, AttributeLayer, AttributeOwner } from "@taskflow/shared";
import { hasNameConflict, normalizeAttributeName, resolveAttributes } from "@taskflow/shared";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { createAttribute, deleteAttribute, updateAttribute } from "@/lib/attribute-api";

const SAVE_DEBOUNCE_MS = 500;

interface AttributesSectionProps {
    /** The owning record's machine; every save goes there. */
    backendId: string;
    owner: AttributeOwner;
    /** Own attributes, editable here. */
    attributes: Attribute[];
    /** Lower-precedence layers, read-only. Empty for a project. */
    inheritedLayers: AttributeLayer[];
    /** Prefix for input ids, so task and project panels don't collide. */
    idPrefix: string;
    /** Lists every resolved attribute, own ones included, with no editing controls. */
    readOnly?: boolean;
}

type DraftField = "name" | "value";
type Drafts = Record<string, Partial<Record<DraftField, string>>>;

const scopeLabels: Record<string, string> = {
    project: "project",
    parent: "parent task",
    task: "task",
};

function AttributesSection({
    backendId,
    owner,
    attributes,
    inheritedLayers,
    idPrefix,
    readOnly = false,
}: AttributesSectionProps) {
    const [error, setError] = useState<string | null>(null);
    // A field with a draft is being edited; without one it renders the store
    // value. Clearing a draft is how a settled save hands control back to the
    // store.
    const [drafts, setDrafts] = useState<Drafts>({});
    // Pending debounced saves, keyed `${attrId}:${field}`. Each entry keeps its
    // own `run` so it can be flushed early — on blur, on owner switch, or on
    // unmount — with the exact owner and text captured when it was scheduled.
    const pending = useRef(
        new Map<string, { timer: ReturnType<typeof setTimeout>; run: () => void }>(),
    );

    // The text of each field's latest save still awaiting its reply, keyed
    // `${attrId}:${field}`, and the attributes last rendered. An edit is a
    // no-op only against these: the attribute captured with the keystroke
    // predates a save sent or answered since, so changing a value back while
    // its save is in flight would otherwise be skipped and the save would win.
    const inFlight = useRef(new Map<string, string>());
    const latestAttributes = useRef(attributes);
    useEffect(() => {
        latestAttributes.current = attributes;
    }, [attributes]);

    // The component's own layer is always shadowed out of `inherited` below
    // (it's filtered by id), so this scope label never actually renders — but
    // keep it honest for the owner kind rather than hardcoding "task", since
    // this same component renders a project's own attributes too.
    const ownScope = owner.taskId ? "task" : "project";

    // Inherited rows shadowed by an own attribute must not be shown, so resolve
    // the full stack and keep only the entries the own list did not shadow.
    const resolved = useMemo(
        () => resolveAttributes([...inheritedLayers, { scope: ownScope, attributes }]),
        [attributes, inheritedLayers, ownScope],
    );
    const inherited = useMemo(
        () => resolved.filter((a) => !attributes.some((own) => own.id === a.id)),
        [attributes, resolved],
    );
    // Read-only, own attributes are listed the way inherited ones are.
    const listed = readOnly ? resolved : inherited;
    const editable = readOnly ? [] : attributes;

    const setDraft = useCallback((attrId: string, field: DraftField, text: string) => {
        setDrafts((current) => ({
            ...current,
            [attrId]: { ...current[attrId], [field]: text },
        }));
    }, []);

    /**
     * Hand the field back to the store, but only if the user has not typed past
     * what this save carried. Clearing unconditionally would revert a newer
     * draft to the older value an in-flight request is about to confirm.
     */
    const clearDraftIfUnchanged = useCallback((attrId: string, field: DraftField, text: string) => {
        setDrafts((current) => {
            const entry = current[attrId];
            if (!entry || entry[field] !== text) return current;
            const { [field]: _cleared, ...remaining } = entry;
            if (Object.keys(remaining).length === 0) {
                const { [attrId]: _removed, ...next } = current;
                return next;
            }
            return { ...current, [attrId]: remaining };
        });
    }, []);

    const flush = useCallback((key: string) => {
        const entry = pending.current.get(key);
        if (!entry) return;
        clearTimeout(entry.timer);
        pending.current.delete(key);
        entry.run();
    }, []);

    const schedule = useCallback((key: string, run: () => void) => {
        const existing = pending.current.get(key);
        if (existing) clearTimeout(existing.timer);
        pending.current.set(key, {
            timer: setTimeout(() => {
                pending.current.delete(key);
                run();
            }, SAVE_DEBOUNCE_MS),
            run,
        });
    }, []);

    // Flush rather than drop on owner switch and unmount: a debounced edit the
    // user made just before closing the panel must still reach the server, and
    // it must reach the owner it was typed against.
    //
    // Keyed on a stable primitive (not `owner` itself): callers commonly pass
    // an inline object literal, which is a fresh reference on every render, so
    // depending on `owner` would flush on any unrelated parent re-render and
    // wipe whatever the user is mid-typing. The cleanup only ever reads the
    // `pending` ref, never `owner`, so it stays correct even though `owner`
    // isn't in the deps.
    const ownerKey = `${backendId}:${owner.taskId ?? owner.projectId}`;
    const activeOwnerKeyRef = useRef<string | null>(ownerKey);
    useEffect(() => {
        activeOwnerKeyRef.current = ownerKey;
        const inFlight = pending.current;
        return () => {
            activeOwnerKeyRef.current = null;
            for (const entry of [...inFlight.values()]) {
                clearTimeout(entry.timer);
                entry.run();
            }
            inFlight.clear();
            // An owner switch (or unmount) must not let this owner's error
            // banner or in-progress drafts bleed into the next one -- flush
            // first, above, so pending work is not lost, then reset.
            setError(null);
            setDrafts({});
        };
    }, [ownerKey]);

    /**
     * Builds the save for one edit, capturing the owner and sibling list from
     * the render that produced the keystroke. A flush that fires after the
     * panel switched tasks therefore still writes to the right owner.
     */
    const makeCommit = useCallback(
        (attribute: Attribute, field: DraftField, text: string): (() => void) => {
            const targetBackend = backendId;
            const targetOwner = owner;
            const targetOwnerKey = ownerKey;
            const siblings = attributes;
            const key = `${attribute.id}:${field}`;
            const isSameOwner = () => activeOwnerKeyRef.current === targetOwnerKey;
            const settle = () => {
                if (isSameOwner()) clearDraftIfUnchanged(attribute.id, field, text);
            };
            const current = () =>
                inFlight.current.get(key) ??
                latestAttributes.current.find((a) => a.id === attribute.id)?.[field] ??
                attribute[field];
            const send = (sent: string, updates: { name?: string; value?: string }) => {
                inFlight.current.set(key, sent);
                const settled = () => {
                    if (inFlight.current.get(key) === sent) inFlight.current.delete(key);
                };
                return updateAttribute(targetBackend, targetOwner, attribute.id, updates).finally(
                    settled,
                );
            };

            return () => {
                if (field === "value") {
                    if (text === current()) {
                        settle();
                        return;
                    }
                    if (isSameOwner()) setError(null);
                    void send(text, { value: text })
                        .then(settle)
                        .catch((err: unknown) => {
                            if (!isSameOwner()) return;
                            setError(
                                err instanceof Error ? err.message : "Failed to update attribute",
                            );
                            settle();
                        });
                    return;
                }

                const name = normalizeAttributeName(text);
                if (name === current()) {
                    settle();
                    return;
                }
                // These two are local, synchronous rejections, not a server
                // round-trip: nothing else can resolve them, so `settle()` here
                // would always match against the very text that just failed
                // and wipe it out from under the user's cursor. Leave the
                // draft alone so they can keep editing.
                if (!name) {
                    if (isSameOwner()) setError("Attribute name cannot be empty");
                    return;
                }
                if (hasNameConflict(siblings, name, attribute.id)) {
                    if (isSameOwner()) setError(`"${name}" already exists here`);
                    return;
                }
                if (isSameOwner()) setError(null);
                void send(name, { name })
                    .then(settle)
                    .catch((err: unknown) => {
                        if (!isSameOwner()) return;
                        setError(err instanceof Error ? err.message : "Failed to rename attribute");
                        settle();
                    });
            };
        },
        [attributes, backendId, clearDraftIfUnchanged, owner, ownerKey],
    );

    const handleChange = useCallback(
        (attribute: Attribute, field: DraftField, text: string) => {
            setDraft(attribute.id, field, text);
            schedule(`${attribute.id}:${field}`, makeCommit(attribute, field, text));
        },
        [makeCommit, schedule, setDraft],
    );

    const addAttribute = useCallback(() => {
        let candidate = "new-attribute";
        let suffix = 2;
        while (hasNameConflict(attributes, candidate)) {
            candidate = `new-attribute-${suffix}`;
            suffix += 1;
        }
        const targetOwnerKey = ownerKey;
        setError(null);
        void createAttribute(backendId, owner, candidate, "").catch((err: unknown) => {
            if (activeOwnerKeyRef.current !== targetOwnerKey) return;
            setError(err instanceof Error ? err.message : "Failed to add attribute");
        });
    }, [attributes, backendId, owner, ownerKey]);

    const removeAttribute = useCallback(
        (attrId: string) => {
            // Cancel (do not flush) both pending saves for this attribute: a
            // debounced edit that fires after the delete goes out would target
            // an attribute that no longer exists and surface a spurious
            // "Attribute not found" error.
            for (const field of ["name", "value"] as const) {
                const key = `${attrId}:${field}`;
                const entry = pending.current.get(key);
                if (entry) {
                    clearTimeout(entry.timer);
                    pending.current.delete(key);
                }
            }
            setDrafts((current) => {
                if (!(attrId in current)) return current;
                const { [attrId]: _dropped, ...rest } = current;
                return rest;
            });
            const targetOwnerKey = ownerKey;
            setError(null);
            void deleteAttribute(backendId, owner, attrId).catch((err: unknown) => {
                if (activeOwnerKeyRef.current !== targetOwnerKey) return;
                setError(err instanceof Error ? err.message : "Failed to delete attribute");
            });
        },
        [backendId, owner, ownerKey],
    );

    return (
        <div>
            <div className="flex items-center justify-between">
                <span className="text-muted-foreground text-xs font-medium">Attributes</span>
                {!readOnly && (
                    <Button
                        variant="ghost"
                        size="icon-xs"
                        onClick={addAttribute}
                        aria-label="Add attribute"
                        tooltip="Add attribute"
                        tooltipSide="bottom">
                        <PenIcon name="plus" className="h-3 w-3" />
                    </Button>
                )}
            </div>

            {listed.length > 0 && (
                <div className="mt-2 space-y-1">
                    {listed.map((attribute) => (
                        <div
                            key={attribute.id}
                            className={`flex items-center gap-2 text-xs ${attribute.scope === ownScope ? "" : "opacity-70"}`}>
                            <span className="border-border text-muted-foreground shrink-0 rounded border px-1 py-0.5 text-[10px]">
                                {scopeLabels[attribute.scope] ?? attribute.scope}
                            </span>
                            <span className="text-secondary-foreground min-w-0 flex-1 truncate">
                                {attribute.name}
                            </span>
                            <span className="text-muted-foreground min-w-0 flex-1 truncate">
                                {attribute.value}
                            </span>
                        </div>
                    ))}
                </div>
            )}

            <div className="mt-2 space-y-1">
                {editable.map((attribute) => (
                    <div key={attribute.id} className="flex items-center gap-1">
                        <Input
                            id={`${idPrefix}-attr-name-${attribute.id}`}
                            aria-label="Attribute name"
                            value={drafts[attribute.id]?.name ?? attribute.name}
                            onChange={(e) => handleChange(attribute, "name", e.target.value)}
                            onBlur={() => flush(`${attribute.id}:name`)}
                            placeholder="name"
                            className="flex-1"
                        />
                        <Input
                            id={`${idPrefix}-attr-value-${attribute.id}`}
                            aria-label="Attribute value"
                            value={drafts[attribute.id]?.value ?? attribute.value}
                            onChange={(e) => handleChange(attribute, "value", e.target.value)}
                            onBlur={() => flush(`${attribute.id}:value`)}
                            placeholder="value"
                            className="flex-1"
                        />
                        <Button
                            variant="ghost"
                            size="icon-xs"
                            onClick={() => removeAttribute(attribute.id)}
                            aria-label={`Delete attribute ${attribute.name}`}
                            tooltip="Delete attribute"
                            tooltipSide="bottom">
                            <PenIcon name="delete" className="h-3 w-3" />
                        </Button>
                    </div>
                ))}
            </div>

            {editable.length === 0 && listed.length === 0 && (
                <p className="text-muted-foreground mt-1 text-xs">No attributes yet.</p>
            )}

            {error && <p className="text-destructive mt-1 text-xs">{error}</p>}
        </div>
    );
}

export { AttributesSection };
