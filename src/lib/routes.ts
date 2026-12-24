// URL path of the learner portal (login + dashboard), e.g. https://thenexaira.com/learn
export const PORTAL_PATH = '/learn';

export const portalUrl = () => `${window.location.origin}${PORTAL_PATH}`;
