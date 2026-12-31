export const ENGINE_OWNED_ENSURED_INDEXES: ({
    className: string;
    ensuredIndexes: {
        _session_token_1: {
            keys: {
                sessionToken: number;
            };
            isUnique: boolean;
        };
        refreshTokenHash_1: {
            keys: {
                refreshTokenHash: number;
            };
        };
        previousRefreshTokenHash_1: {
            keys: {
                previousRefreshTokenHash: number;
            };
        };
        _p_user_1_installationId_1: {
            keys: {
                user: number;
                installationId: number;
            };
            fieldTypes: {
                user: {
                    type: string;
                    targetClass: string;
                };
            };
        };
        expiresAt_1: {
            keys: {
                expiresAt: number;
            };
            expireAfterSeconds: number;
        };
        installationId_1?: undefined;
    };
} | {
    className: string;
    ensuredIndexes: {
        installationId_1: {
            keys: {
                installationId: number;
            };
        };
        _session_token_1?: undefined;
        refreshTokenHash_1?: undefined;
        previousRefreshTokenHash_1?: undefined;
        _p_user_1_installationId_1?: undefined;
        expiresAt_1?: undefined;
    };
})[];
export function withTheEngineOwnedIndexes(classes: any[] | null | undefined, engineOwnedClasses?: any[]): any[];
