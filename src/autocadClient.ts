import axios from 'axios';
import { McpError, ErrorCode } from "@modelcontextprotocol/sdk/types.js";

const PLUGIN_URL = process.env.AUTOCAD_PLUGIN_URL || "http://localhost:12345";
const AUTH_TOKEN = process.env.MCP_AUTOCAD_TOKEN || "default-secret-token";

/**
 * Per-request timeout. AutoCAD runs plugin requests only when it is idle at the command prompt, so a
 * request sent while a long command (a -PLOT, a ZOOM on a big drawing) is still running waits for it.
 * 5 s was too short; default 30 s, configurable with AUTOCAD_PLUGIN_TIMEOUT_MS.
 */
export function getPluginTimeoutMs(env: NodeJS.ProcessEnv = process.env): number {
    const v = Number(env.AUTOCAD_PLUGIN_TIMEOUT_MS);
    return Number.isFinite(v) && v > 0 ? v : 30_000;
}

export interface AutoCADResponse {
    status?: string;
    error?: string;
    [key: string]: any;
}

/**
 * Checks whether the AutoCAD plugin is reachable (non-throwing).
 * Returns true if the plugin responds with any HTTP status ≤ 499.
 */
export async function isPluginAvailable(): Promise<boolean> {
    try {
        // __ping__ is answered by the HTTP thread without waiting for AutoCAD's main thread.
        await axios.post(PLUGIN_URL, { command: "__ping__", args: {} }, {
            headers: { "Authorization": `Bearer ${AUTH_TOKEN}` },
            timeout: 2000,
            validateStatus: s => s < 500,
        });
        return true;
    } catch {
        return false;
    }
}

export async function sendAutoCADCommand(command: string, args: Record<string, any> = {}): Promise<AutoCADResponse> {
    const timeout = getPluginTimeoutMs();
    try {
        const response = await axios.post(PLUGIN_URL, {
            command,
            args
        }, {
            headers: {
                "Authorization": `Bearer ${AUTH_TOKEN}`
            },
            timeout
        });

        if (response.data && response.data.error) {
            throw new McpError(ErrorCode.InternalError, `Plugin Error: ${response.data.error}`);
        }

        return response.data;
    } catch (error: any) {
        if (axios.isAxiosError(error)) {
            if (error.code === 'ECONNREFUSED') {
                throw new McpError(ErrorCode.InternalError, "Could not connect to AutoCAD Plugin. Is AutoCAD running with the plugin loaded?");
            }
            if (error.code === 'ECONNABORTED' || /timeout/i.test(error.message)) {
                throw new McpError(ErrorCode.InternalError,
                    `AutoCAD did not answer '${command}' within ${timeout} ms. AutoCAD is probably busy with a previous command ` +
                    `(or a command is waiting for input). The operation may still complete: verify before retrying. ` +
                    `Raise AUTOCAD_PLUGIN_TIMEOUT_MS if this is expected.`);
            }
            // The plugin answers errors with HTTP 400/500 and {error: "..."}: surface that message
            // instead of axios' generic "Request failed with status code 500".
            const status = error.response?.status;
            const pluginMessage = error.response?.data?.error;
            if (pluginMessage) {
                const code = status === 400 ? ErrorCode.InvalidParams : ErrorCode.InternalError;
                throw new McpError(code, `Plugin Error (HTTP ${status}): ${pluginMessage}`);
            }
            throw new McpError(ErrorCode.InternalError, `AutoCAD Plugin Request Failed: ${error.message}`);
        }
        throw error;
    }
}
