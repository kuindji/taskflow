export type TabScope =
    | { kind: "task"; taskId: string }
    | { kind: "project"; projectId: string }
    | { kind: "master" };
