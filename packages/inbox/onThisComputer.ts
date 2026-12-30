export const onThisComputer = (hostname: string = window.location.hostname): boolean => /^(localhost|.+\.localhost|127\.0\.0\.1|\[?::1\]?)$/i.test(hostname);
