import type { StatusComments } from '../../src/engine/status-comment.ts';

/** One comment no one has posted yet: `shown` gives its body as last created or edited. */
export const shownComment = (): { comments: StatusComments; shown: () => string } => {
  let shown = '';
  return {
    comments: {
      find: async () => undefined,
      read: async () => undefined,
      create: async (_repo, _issue, body) => {
        shown = body;
        return 1;
      },
      edit: async (_repo, _comment, body) => {
        shown = body;
        return 'edited';
      },
    },
    shown: () => shown,
  };
};
