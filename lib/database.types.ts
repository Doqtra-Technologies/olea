// Supabase schema types for the server-side client, written by hand to match supabase/migrations.
// Update this file with every migration (or generate it: `npx supabase gen types typescript --project-id <staging ref>`).

type NotificationStatus = "pending" | "sent" | "unconfirmed" | "failed";
// "formsubmit" and "postmark" remain valid in the database for historic rows; the app now writes only mailgun or resend.
type NotificationProvider = "mailgun" | "resend" | "formsubmit" | "postmark";
type TeamStatus = "new" | "contacted" | "booked" | "declined" | "spam";

type EnquiryRow = {
  id: string;
  submission_id: string;
  created_at: string;
  booking_option: string;
  event_date: string;
  start_time: string;
  guests: number;
  event_type: string;
  first_name: string;
  last_name: string;
  email: string;
  mobile: string | null;
  message: string | null;
  notification_status: NotificationStatus;
  notification_provider: NotificationProvider | null;
  correlation_id: string | null;
  send_claimed_at: string | null;
  notified_at: string | null;
  team_status: TeamStatus;
  updated_at: string;
};

type EnquiryInsert = Pick<
  EnquiryRow,
  | "submission_id"
  | "booking_option"
  | "event_date"
  | "start_time"
  | "guests"
  | "event_type"
  | "first_name"
  | "last_name"
  | "email"
> &
  Partial<Omit<EnquiryRow, "submission_id" | "booking_option" | "event_date" | "start_time" | "guests" | "event_type" | "first_name" | "last_name" | "email">>;

export type Database = {
  public: {
    Tables: {
      private_dining_enquiries: {
        Row: EnquiryRow;
        Insert: EnquiryInsert;
        Update: Partial<EnquiryRow>;
        Relationships: [];
      };
    };
    Views: { [_ in never]: never };
    Functions: {
      claim_private_dining_enquiry_send: { Args: { p_id: string }; Returns: boolean };
    };
    Enums: { [_ in never]: never };
    CompositeTypes: { [_ in never]: never };
  };
};
