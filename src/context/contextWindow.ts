import { ContextInfo, ModelInfo, ProviderKind } from '../types';

export interface ContextResolutionInput {
  kind: ProviderKind;
  /** Manual value from the connection profile (0/undefined = auto). */
  override?: number;
  model?: ModelInfo;
  /** Limit learned from a context-overflow error for this profile + model. */
  learned?: number;
  /** LM Studio: the context length the model was last seen loaded with. */
  lastLoaded?: number;
  /** Assumed by the profile's provider preset when the server reports nothing. */
  presetContext?: number;
  /** The "Default Context Window" setting. */
  defaultContext: number;
}

/**
 * Decides which context window to budget against.
 * Priority: manual override → LM Studio's live loaded context → limit learned from an overflow error →
 * context reported by the server → the context LM Studio last loaded the model with → model maximum →
 * default setting.
 */
export function resolveContextWindow(input: ContextResolutionInput): ContextInfo {
  const { kind, override, model, learned, defaultContext } = input;

  if (override && override > 0) {
    return { contextWindow: override, source: 'override', description: 'Set manually in the connection profile.' };
  }
  if (kind === 'lmstudio' && model?.loaded && model.loadedContext) {
    return {
      contextWindow: model.loadedContext,
      source: 'loaded',
      description: 'Detected from LM Studio: the context length the model is currently loaded with.',
    };
  }
  if (learned && learned > 0) {
    return {
      contextWindow: learned,
      source: 'learned',
      description: 'Learned from a context-overflow error returned by the server.',
    };
  }
  if (model?.loadedContext) {
    return {
      contextWindow: model.loadedContext,
      source: 'server',
      description: `Detected from the server${model.source ? ` (${model.source})` : ''}.`,
    };
  }
  // LM Studio reports a model as not loaded while it is being reloaded (and after an engine restart or idle
  // unloading), and it loads it again with the same settings: the last loaded size is the best estimate.
  // Guessing 8K instead made the agent compact a 21K conversation down to 5K for nothing.
  if (kind === 'lmstudio' && input.lastLoaded && input.lastLoaded > 0) {
    return {
      contextWindow: model?.maxContext ? Math.min(input.lastLoaded, model.maxContext) : input.lastLoaded,
      source: 'remembered',
      description: 'LM Studio does not have the model loaded right now (it loads it on the next request), so the context length it was last loaded with is used until then.',
    };
  }
  if (model?.maxContext) {
    if (kind === 'lmstudio') {
      // LM Studio picks the context length when it loads the model, often far below the model maximum.
      const ctx = Math.min(model.maxContext, defaultContext);
      return {
        contextWindow: ctx,
        source: 'default',
        description: model.loaded
          ? `LM Studio did not report the loaded context length; using the smaller of the model maximum (${model.maxContext}) and the Default Context Window setting.`
          : `The model is not loaded yet. LM Studio chooses the context length when it loads the model, so the smaller of the model maximum (${model.maxContext}) and the Default Context Window setting is used until then.`,
      };
    }
    return {
      contextWindow: model.maxContext,
      source: 'model-max',
      description: "The model's maximum context, as reported by the server.",
    };
  }
  if (input.presetContext && input.presetContext > 0) {
    return {
      contextWindow: input.presetContext,
      source: 'preset',
      description:
        "The provider's model list does not report context sizes, so the size assumed by the connection preset is used. If the server reports an overflow, the real limit is learned automatically; set the exact value in the connection profile if you know it.",
    };
  }
  return {
    contextWindow: defaultContext,
    source: 'default',
    description: 'The server did not report a context length, so the Default Context Window setting is used. Set the exact value in the connection profile if you know it.',
  };
}
