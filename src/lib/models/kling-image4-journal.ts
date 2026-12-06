import { KlingImage4RequestError, type KlingImage4Receipt } from './kling-image4';
import { createImageSubmissionJournal } from './image-submission-journal';
import type { GenerateImageRequest } from './types';

export function createKlingImage4Journal(userId: string, requestId: string): Pick<GenerateImageRequest, 'beforeKlingImage4Submit' | 'onKlingImage4Receipt'> {
  const journal = createImageSubmissionJournal<KlingImage4Receipt>(
    'kling-image4', userId, requestId, (message, taskId) => new KlingImage4RequestError(message, taskId),
  );
  return { beforeKlingImage4Submit: journal.claim, onKlingImage4Receipt: journal.save };
}
