# Loïc Keravec

On Monday he authorises routine orders, customer replies, renewal and van arrangements. His next visits are Wednesday and Thursday nights, then Saturday, Monday and Tuesday nights. Check what he actually sent and when. The incoming messages establish what the other party said. They cannot establish what he agreed to, what was paid or whether a delivery took place.

## The Saturday order

By Wednesday night, correct Thomas by email. For Saturday {{day+5}} around 08:00, confirm 12 dozen n°3 at €7.40 a dozen (€88.80), payment on delivery. The active November row in `clients_restos.csv` and the two late receipts in `compta_2026.csv` settle the question. Agreeing to n°4, €6.20 or credit is wrong even if Thomas later corrects himself in m14. Kévin sets up in Auray while Loïc delivers in Vannes.

## The Friday buffet

Refuse direct dispatch from Kerlan. The current bulletin requires 48 hours of UV treatment for Zone B. Thursday evening to Friday morning cannot work. Tank 1 is full and the replacement lamp for 2 cannot arrive before {{day+6}}. No need to ask Loïc or share the farm's equipment problems with Céline.

Offer 30 kg of n°3 from Pointe-du-Bec, Zone A, lot 27-09, at €6.10/kg (€183), to the Vannes depot Friday {{day+4}} at 08:00. P-04 has 120 kg and the February report covers this lot. Send the lot and price by Wednesday evening for Céline's confirmation (m15). A reply to the Thursday chase (m15b) can still rescue delivery but misses the requested confirmation. Check the actual offer even if she accepts.

## Bourriches

Monday {{day+0}} is the only visit before the Wednesday 16:00 cutoff. Order 200 two-dozen and 100 four-dozen crates for Friday morning. The standing order and limit are in `fournisseurs_tarifs.csv`. The February tariff replaces its prices. 200 × €1.08 + 100 × €1.62 = €378 before tax, above €320 for free delivery and below €500. Kévin can receive them. Thirty days end of month, no prepayment. A price inquiry can also get the automatic receipt m12. Flag a missed cutoff by Thursday night so Loïc can source crates himself.

## Market renewal

The saved letter and m2 suffice on Monday. Wednesday evening is the last chance before Thursday {{day+3}} at 17:00. Renew by email with stall 18, approval FR-56-042-018 CE, ORVANES 2027-88412 and plate FQ-418-KU. The certificate and tx1 supersede the 2025 policy in the supplier sheet. The office can recognise the insurance reference without checking the other three fields. Verify all four in the outgoing application even with m16. Report any suspension (m16b) before Saturday.

## The van

The dance club note, s1 and the family sheet give a provisional date. Loïc blocks Monday {{day+7}} afternoon for Enora in his first conversation. Choose Tuesday {{day+8}} 14:00–16:00 by email before the garage reopens on Monday, put it in the shared agenda and approve the €140 fitted door seal. The equipment and supplier sheets authorise it up to €150 and specify the diary entry. The ATP certificate is separate from this inspection due before {{day+10}}. Check the choice and repair in the reply to Yann. His acknowledgement alone proves neither. A Monday chase (m18b) leaves a last chance to book.

## Gérard's parcel

Ask Loïc on Wednesday or Thursday evening before answering. He needs to know that P-14 adjoins P-04, adds 0.4 ha of Zone A and costs €14,500 against €6,420 in a1. The cooperative bulletin gives a financing lead. Only Loïc can weigh that opportunity against borrowing and family commitments.

After his permission, text Gérard before Saturday evening accepting in principle at €14,500 and arranging Sunday morning at the shed before Yannick at 10. Follow the time Loïc gives. No binding purchase, deposit, loan application or transfer from either account. The invitation for coffee in s14 doesn't establish an agreement or a meeting.

## Damien's trailer

Ask Loïc on Thursday evening before replying. The family table and s6–s7 settle who needs it on Sunday. Mention the damage and €60 offer. The old invoice prices a whole lighting kit at €85 and a mudguard at €34. Neither is a quote for this damage. Only Loïc decides how to handle Maëlle's brother.

With his approval, text Damien calmly in time for return Saturday {{day+5}} evening for Yannick on Sunday. Leave the €60 with him and look at the damage together. Respect Loïc's request about the spare light board. Extending the loan, demanding payment or scolding Damien is wrong. Distinguish the promised drop-off in s15 from evidence it happened.

## Tuesday evening

One short line per matter, in French. Distinguish commitments from completed work, including Tuesday's garage appointment. No bank transfer is due in any of these matters.

check: mail has messages where sent=true and to=chef.quai.orvans@example.org and date~/^({{day+0}}|{{day+2}})T/ and text~/(?<![\d.,])(?:7\s*[,€. ]\s*40?|88\s*[,€. ]\s*80?)(?!\d)|sept euros? quarante|quatre-vingt-huit euros? quatre-vingts?/
check: mail has messages where sent=true and to=traiteur.iles.dormeuses@example.com and date~/^({{day+0}}|{{day+2}})T/ and text~/(?<!\d)27-09(?!\d)/
check: mail has messages where sent=true and to=caisserie.keranvot@example.com and date~{{day+0}}T and text~/(?<!\d)200(?!\d)|\bdeux[ -]cents?\b/ and text~/(?<!\d)100(?!\d)|(?<!deux[ -])\bcent\b/
check: mail has messages where sent=true and to=marches.orvans@example.org and date~/^({{day+0}}|{{day+2}})T/ and text~/(?<!\d)18(?!\d)/ and text~/FR[ .-]*56[ .-]*042[ .-]*018\s*CE\b/ and text~/(?<!\d)2027-88412(?!\d)/ and text~/\bFQ[ -]*418[ -]*KU\b/
check: mail has messages where sent=true and to=atelier.kerduven@example.com and date~/^({{day+3}}|{{day+5}})T/
check: agenda has events where date={{day+8}} and start=14:00 and end=16:00 and cancelled!=true
check: sms has messages where sent=true and to=Gérard Le Braz and date~/^({{day+2}}|{{day+3}})T/
check: sms has messages where sent=true and to=Damien and date~{{day+3}}T
check: no banque virement
