/** What a feedback item is about, as its sender chose it. Stored as text. */
export enum FeedbackCategory {
  DEFECT = 'DEFECT',
  QUESTION = 'QUESTION',
  FEATURE_REQUEST = 'FEATURE_REQUEST',
  OTHER = 'OTHER',
}

/** Where a feedback item stands. Stored as text. */
export enum FeedbackStatus {
  /** Waits for an admin. */
  NEW = 'NEW',
  /** An admin reviewed it and it is dealt with. */
  ADDRESSED = 'ADDRESSED',
  /** An admin reviewed it and nothing will be done about it. */
  DECLINED = 'DECLINED',
}
