export function enforcementOfTheEngine(): {
    isEnforced: boolean;
    reason?: undefined;
} | {
    isEnforced: boolean;
    reason: string;
};
export function refuseLimitedSessionsIn({ Auth, ParseError, isLimited }: {
    Auth: any;
    ParseError: any;
    isLimited?: (props: {
        config?: any;
        sessionToken: string;
    }) => Promise<boolean>;
}): () => void;
export function installTheRefusalOfLimitedSessions({ loadAuth, ParseError, }?: {
    loadAuth?: () => Promise<any>;
    ParseError?: any;
}): Promise<{
    isInstalled: boolean;
    reason?: string;
}>;
export default installTheRefusalOfLimitedSessions;
