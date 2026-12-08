"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle, Rocket, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

const EXAMPLES = [
  {
    label: "Add to cart",
    url: "https://www.saucedemo.com",
    goal: "Log in using standard_user and secret_sauce, add the Sauce Labs Backpack to the cart, and verify the cart badge shows 1",
  },
  {
    label: "Locked-out user",
    url: "https://www.saucedemo.com",
    goal: "Try to log in as locked_out_user with password secret_sauce and verify that an error message explains the user is locked out",
  },
];

export function NewRunForm() {
  const router = useRouter();
  const [targetUrl, setTargetUrl] = useState("https://www.saucedemo.com");
  const [goal, setGoal] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch("/api/runs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ targetUrl: targetUrl.trim(), goal: goal.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as { runId?: string; error?: string };
      if (res.status !== 202 || !body.runId) {
        setError(body.error ?? `Could not start the run (HTTP ${res.status}).`);
        setSubmitting(false);
        return;
      }
      // Stay in the "Launching..." state while the replay page loads.
      router.push(`/runs/${body.runId}`);
    } catch {
      setError("Network error: could not reach the server.");
      setSubmitting(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <Rocket className="size-4 text-sky-400" />
          New Autonomous Test Run
        </CardTitle>
        <CardDescription>
          Describe a goal in plain English. An AI agent drives a real headless Chromium until it can verify the
          goal, recording a screenshot and every console/network error at each step.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className="grid gap-5 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <div className="grid content-start gap-2">
            <Label htmlFor="targetUrl">Target URL</Label>
            <Input
              id="targetUrl"
              type="url"
              required
              value={targetUrl}
              onChange={(e) => setTargetUrl(e.target.value)}
              placeholder="https://example.com"
              className="font-mono"
            />
            <div className="mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Sparkles className="size-3.5" />
              Try an example:
              {EXAMPLES.map((example) => (
                <Button
                  key={example.label}
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => {
                    setTargetUrl(example.url);
                    setGoal(example.goal);
                  }}
                >
                  {example.label}
                </Button>
              ))}
            </div>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="goal">Goal</Label>
            <Textarea
              id="goal"
              required
              minLength={10}
              maxLength={2000}
              rows={4}
              value={goal}
              onChange={(e) => setGoal(e.target.value)}
              placeholder="e.g. Log in using standard_user and secret_sauce, add the Sauce Labs Backpack to the cart, and verify the cart badge shows 1"
            />
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p role="alert" className="text-sm text-red-400">
                {error}
              </p>
              <Button type="submit" size="lg" disabled={submitting} className="ml-auto px-4">
                {submitting ? <LoaderCircle className="animate-spin" /> : <Rocket />}
                {submitting ? "Launching..." : "Launch test run"}
              </Button>
            </div>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
