import {
  Body,
  Container,
  Head,
  Heading,
  Hr,
  Html,
  Link,
  Preview,
  render,
  Section,
  Text,
} from 'react-email';

export interface ForwardingConfirmationEmailProps {
  huntName: string;
  forwardingAddress: string;
  confirmationCode: string | null;
  confirmationUrl: string | null;
  appUrl: string;
}

export function ForwardingConfirmationEmail(props: ForwardingConfirmationEmailProps) {
  return (
    <Html lang="en">
      <Head />
      <Preview>Gmail forwarding confirmation for {props.huntName}</Preview>
      <Body
        style={{
          backgroundColor: '#fafaf9',
          color: '#1c1917',
          fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
          fontSize: '18px',
          lineHeight: '1.6',
          margin: 0,
          padding: '24px 12px',
        }}
      >
        <Container
          style={{
            backgroundColor: '#ffffff',
            border: '2px solid #d6d3d1',
            borderRadius: '16px',
            margin: '0 auto',
            maxWidth: '600px',
            padding: '28px',
          }}
        >
          <Heading style={{ color: '#0c0a09', fontSize: '26px', marginTop: 0 }}>
            Confirm Gmail Forwarding for {props.huntName}
          </Heading>
          <Text style={{ fontSize: '18px', color: '#292524' }}>
            Google sent a forwarding confirmation message to{' '}
            <strong>{props.forwardingAddress}</strong>.
          </Text>

          {props.confirmationCode ? (
            <Section
              style={{
                backgroundColor: '#f5f5f4',
                border: '2px solid #78716c',
                borderRadius: '12px',
                padding: '16px 20px',
                margin: '20px 0',
              }}
            >
              <Text style={{ margin: 0, fontSize: '16px', color: '#44403c' }}>
                Confirmation Code
              </Text>
              <Text
                style={{
                  margin: '6px 0 0',
                  fontSize: '30px',
                  fontWeight: 700,
                  letterSpacing: '0.08em',
                  color: '#0c0a09',
                }}
              >
                {props.confirmationCode}
              </Text>
            </Section>
          ) : null}

          {props.confirmationUrl ? (
            <Section style={{ margin: '20px 0' }}>
              <Link
                href={props.confirmationUrl}
                style={{
                  display: 'inline-block',
                  backgroundColor: '#1e3a8a',
                  color: '#ffffff',
                  fontSize: '18px',
                  fontWeight: 700,
                  textDecoration: 'none',
                  padding: '14px 24px',
                  borderRadius: '12px',
                }}
              >
                Confirm Forwarding in Gmail
              </Link>
            </Section>
          ) : null}

          <Text style={{ fontSize: '16px', color: '#44403c' }}>
            If you did not request automatic email forwarding to Housing Scout, you can safely
            ignore this message.
          </Text>
          <Hr style={{ borderColor: '#e7e5e4', margin: '24px 0' }} />
          <Text style={{ fontSize: '15px', color: '#57534e', marginBottom: 0 }}>
            Manage sources for this search at{' '}
            <Link href={props.appUrl} style={{ color: '#1e3a8a' }}>
              Housing Scout
            </Link>
            .
          </Text>
        </Container>
      </Body>
    </Html>
  );
}

export async function renderForwardingConfirmationEmail(
  props: ForwardingConfirmationEmailProps,
): Promise<{ subject: string; html: string; text: string }> {
  const subject = `Gmail forwarding confirmation for ${props.huntName}`;
  const element = ForwardingConfirmationEmail(props);
  const html = await render(element);
  const text = await render(element, { plainText: true });
  return { subject, html, text };
}
