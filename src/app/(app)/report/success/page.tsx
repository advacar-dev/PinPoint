import type React from "react";
import Link from "next/link";
import { CheckCircle } from "lucide-react";
import { Button } from "~/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "~/components/ui/card";
import { PageContainer } from "~/components/layout/PageContainer";
import { ClearReportDraft } from "./clear-draft";

export default function ReportSuccessPage(): React.JSX.Element {
  return (
    <PageContainer size="narrow">
      <ClearReportDraft />
      <Card className="border-outline-variant bg-surface shadow-lg text-center p-6">
        <CardHeader className="space-y-3 pb-4">
          <CheckCircle
            className="mx-auto size-16 text-primary"
            strokeWidth={2.5}
          />
          <CardTitle className="text-3xl font-bold text-foreground">
            Issue Sent!
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="space-y-3">
            <p className="text-pretty text-lg text-foreground">
              Thank you for reporting this issue.
            </p>
            <p className="text-pretty text-sm text-muted-foreground leading-relaxed">
              Our maintenance team has been notified. We appreciate your help
              keeping these machines running smoothly for everyone.
            </p>
          </div>

          <div className="rounded-lg border border-primary/20 bg-primary/5 p-4 text-left">
            <h4 className="text-balance text-sm font-semibold text-primary mb-1">
              Want to track your reports?
            </h4>
            <p className="text-pretty text-xs text-muted-foreground mb-3">
              Create an account to see status updates. Sign up with the email
              you used here to include reports you&apos;ve already sent.
            </p>
            <Button
              asChild
              size="sm"
              className="w-full bg-primary text-on-primary"
            >
              <Link href="/signup">Join PinPoint</Link>
            </Button>
          </div>

          <div className="flex flex-col gap-3 pt-2">
            <Button
              asChild
              variant="outline"
              className="border-outline-variant text-foreground"
            >
              <Link href="/report">Report Another Issue</Link>
            </Button>
            <Button
              asChild
              variant="ghost"
              className="hover:text-muted-foreground"
            >
              <Link href="/">Return to Dashboard</Link>
            </Button>
          </div>
        </CardContent>
      </Card>
    </PageContainer>
  );
}
