// Team training modules: a video plus a short check that shows the person watched it.
export type TrainingQuestion = { id: string; q: string; options: string[]; answer: number }
export type TrainingModule = {
  slug: string; title: string; summary: string; video: string; length: string
  questions: TrainingQuestion[]
}

export const TRAINING: Record<string, TrainingModule> = {
  'client-portal-status': {
    slug: 'client-portal-status',
    title: 'Keeping item status up to date on the client portal',
    summary: 'Customers on the client portal see the status of every item on their orders. This 1 minute 19 second video shows where you set it and when to change it.',
    video: '/training/client-portal-item-status.mp4',
    length: '1:19',
    questions: [
      {
        id: 'where',
        q: 'Where do you set the status the customer sees for each item?',
        options: ['Inventory board', 'Sales Orders: open the order, then Line Items', 'Client Portals > Messages', 'Purchase Request board'],
        answer: 1,
      },
      {
        id: 'transit',
        q: 'A supplier just shipped an item to us. Which status do you set?',
        options: ['On Order', 'In Transit', 'Received', 'Ready to Ship'],
        answer: 1,
      },
    ],
  },
}
