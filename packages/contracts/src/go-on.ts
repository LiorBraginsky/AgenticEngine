export const goesOnByItself = (start: { trigger: string; text?: string | undefined }): boolean => start.trigger === "external" && start.text === undefined;
