export const LIMITED_SESSION_REFUSAL_CODE: "limitedSession";
export function opennessOfRoute(options: Record<string, any>): {
    isOpen: boolean;
    reason?: string;
};
export function isWithinTheScope({ sessionScope, requestScope }: {
    sessionScope: Record<string, string>;
    requestScope: unknown;
}): boolean;
export function userHandedToTheRoute({ options, user, request, params }: {
    options: Record<string, any>;
    user: any;
    request: Record<string, any>;
    params: Record<string, any>;
}): Promise<{
    user: any;
    sessionScope: Record<string, string> | null;
    isWithheld: boolean;
}>;
export function findTheUserOfTheRoute({ options, userResolver, nativeRequest, request, params }: {
    options: Record<string, any>;
    userResolver: ((props: any) => Promise<any>) | undefined;
    nativeRequest: any;
    request: Record<string, any>;
    params: Record<string, any>;
}): Promise<{
    user: any;
    sessionScope: Record<string, string> | null;
    gatedUserResolver: ((props?: any) => Promise<any>) | undefined;
}>;
export function reportTheRouteThatStaysClosed({ options, routeName }: {
    options: Record<string, any>;
    routeName: string;
}): void;
