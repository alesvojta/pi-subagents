import process from "node:process";

export const LIVE_TEST_MODEL = process.env.PI_SUBAGENT_LIVE_MODEL ?? "zai-messages/glm-5-turbo:high";
