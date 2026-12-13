import { completedInformationRound } from './dispute-information.js';
import type {
  ModerationCase,
  DisputeInformationRequest,
} from './moderation.schema.js';

describe('dispute information review clock', () => {
  const start = new Date('2026-11-01T00:00:00Z');
  const deadline = new Date(+start + 3 * 86400000);
  const review = new Date(+start + 10 * 86400000);
  const row = {
    _id: 'case',
    status: 'Waiting For Information',
    dueAt: review,
    informationRoundId: 'round',
  } as ModerationCase;
  const question = (userId: string): DisputeInformationRequest => ({
    userId,
    question: 'Explain',
    requestedAt: start,
    dueAt: deadline,
  });
  it('waits for all requested parties, then pauses only until the last reply', () => {
    const first = {
      ...question('a'),
      reply: 'Answer',
      repliedAt: new Date(+start + 1000),
    };
    expect(
      completedInformationRound(
        row,
        [first, question('b')],
        new Date(+start + 2000),
      ),
    ).toBeUndefined();
    const result = completedInformationRound(
      row,
      [
        first,
        {
          ...question('b'),
          reply: 'Answer',
          repliedAt: new Date(+start + 3000),
        },
      ],
      new Date(+start + 9000),
    );
    expect(result?.dueAt).toEqual(new Date(+review + 3000));
    expect(result?.round.outcome).toBe('Answered');
  });
  it('does not add worker delay after the information deadline', () => {
    const result = completedInformationRound(
      row,
      [question('a')],
      new Date(+deadline + 86400000),
    );
    expect(result?.dueAt).toEqual(new Date(+review + 3 * 86400000));
    expect(result?.round.closedAt).toEqual(deadline);
    expect(result?.round.outcome).toBe('Expired');
  });
  it('preserves replies and evidence independently of the current round', () => {
    const requests = [
      {
        ...question('a'),
        reply: 'Answer',
        repliedAt: deadline,
        evidenceIds: ['proof'],
      },
    ];
    const result = completedInformationRound(row, requests, deadline)!;
    requests[0].evidenceIds.push('other');
    expect(result.round.requests[0].evidenceIds).toEqual(['proof']);
    expect(
      completedInformationRound(
        { ...row, status: 'Under Review' },
        requests,
        deadline,
      ),
    ).toBeUndefined();
  });
});
