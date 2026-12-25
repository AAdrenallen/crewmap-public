import type { MediaBrowseItem } from '../contracts';

/** The player's lists could not be read. `items`: what is known anyway (the queue of its media session). */
export class BrowseError extends Error {
  constructor(readonly items: MediaBrowseItem[] = []) {
    super('the music app did not give its lists');
  }
}
