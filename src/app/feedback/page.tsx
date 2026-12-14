import type { Metadata } from "next";
import { connection } from "next/server";
import { getSite } from "@/app/_utils/fetchUtils/getSite";
import { getFeedbackApiEndpoint } from "@/app/_utils/fetchUtils/feedbackApiEndpoint";
import FeedbackForm from "./FeedbackForm";
import "./FeedbackForm.css";

export const metadata: Metadata = {
  title: "Feedback",
};

/**
 * Contact Us / Feedback page, like dlp-access's FeedbackPage. The form is a client component, so
 * the feedback endpoint is read here, on the server, and passed in.
 *
 * @returns the feedback form for this site
 */
export default async function FeedbackPage() {
  // Render per request, so the endpoint comes from the server's environment, not the build's
  await connection();
  const site = await getSite();

  return (
    <FeedbackForm
      siteName={ site?.siteName ?? "" }
      feedbackApiEndpoint={ getFeedbackApiEndpoint() }
    />
  );
}
