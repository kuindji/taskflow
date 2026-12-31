export interface RateLimit {
    limit(options: { key: string }): Promise<{ success: boolean }>;
}

/** What `wrangler.jsonc` and the Worker's secrets give. */
export interface Env {
    /** The one app this deployment serves. */
    BUNDLE_ID: string;
    /** "development" or "production". */
    ENVIRONMENT: string;
    /** Hashes of blocked device tokens, comma-separated. */
    BLOCKED: string;
    APNS_KEY: string;
    APNS_KEY_ID: string;
    APNS_TEAM_ID: string;
    SEALING_SECRET: string;
    /** Set only while the sealing secret is being changed. */
    SEALING_SECRET_PREVIOUS?: string;
    TICKET_LIMIT: RateLimit;
    DEVICE_LIMIT: RateLimit;
    REGISTER_LIMIT: RateLimit;
}

export interface RelayDeps {
    fetch: (url: string, init: RequestInit) => Promise<Response>;
    now: () => number;
    /** PEM. Apple's, unless a test gives its own. */
    attestationRoot?: string;
}
