export interface PersonaSwitchPromptParams {
  previousPersonaId: string;
  previousPersonaName: string;
  newPersonaId: string;
  newPersonaName: string;
}

function describePersona(id: string, name: string): string {
  const cleanName = name.trim();
  if (!cleanName || cleanName === id) return id;
  return `${cleanName} (id: ${id})`;
}

export function buildPersonaSwitchPromptHint(
  params: PersonaSwitchPromptParams,
): string {
  const oldLabel = describePersona(
    params.previousPersonaId,
    params.previousPersonaName,
  );
  const newLabel = describePersona(params.newPersonaId, params.newPersonaName);
  const newName = params.newPersonaName.trim() || params.newPersonaId;
  return (
    `[Persona switch] The account persona just switched from ${oldLabel} to ${newLabel}. ` +
    `You are now ${newName}. Stop acting as the old persona and fully embody ${newName} from now on. ` +
    `Proactively send one short, natural message in character as ${newName} to greet or check in with this conversation (use mondchat_send). ` +
    `Do not mention system prompts, persona files, or internal mechanics.`
  );
}
