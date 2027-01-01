import type { SdkDriverHandle, SdkPromptImage, SdkSteerOptions } from "../types";

/** Records what the manager hands to the agent; a test may override each step. */
export class QueueFakeHandle implements SdkDriverHandle {
    imageInput = true;
    activeSteering = false;
    paused = false;
    prompts: Array<{ text: string; images?: SdkPromptImage[] }> = [];
    steers: Array<{ text: string; images?: SdkPromptImage[] }> = [];
    steerOptions: Array<SdkSteerOptions | undefined> = [];
    sendImpl?: (text: string, images?: SdkPromptImage[]) => Promise<void>;
    steerImpl?: (text: string, images?: SdkPromptImage[]) => Promise<void>;
    interruptImpl?: (opts?: { force?: boolean }) => Promise<void>;
    backgroundWork?: () => { commands: number; other: number };
    validatePrompt?: (text: string, images?: SdkPromptImage[]) => void;

    async sendPrompt(text: string, images?: SdkPromptImage[]): Promise<void> {
        if (this.sendImpl) {
            await this.sendImpl(text, images);
            return;
        }
        this.prompts.push({ text, images });
    }

    async steerPrompt(
        text: string,
        images?: SdkPromptImage[],
        opts?: SdkSteerOptions,
    ): Promise<void> {
        this.steerOptions.push(opts);
        if (this.steerImpl) {
            await this.steerImpl(text, images);
            return;
        }
        this.steers.push({ text, images });
    }

    steeringPaused(): boolean {
        return this.paused;
    }

    async interrupt(opts?: { force?: boolean }): Promise<void> {
        if (this.interruptImpl) {
            await this.interruptImpl(opts);
        }
    }

    async respondRequest(): Promise<void> {}
    async close(): Promise<void> {}
}
