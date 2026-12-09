---
name: A última receita
seed: 79
maxPulses: 46
storyClock: { start: "23:20", minutesPerPulse: 2 }
setting: kitchen
props: [bancada, panela, caderno, porta]
language: pt-BR
settings:
  pulseIntervalMs: 3000
channels:
  - { id: cozinha, type: public_channel, name: cozinha-da-casa-norte, default: true, members: [nadia, leandro, saura] }
familiarity:
  nadia:leandro: friends
  nadia:saura: friends
  leandro:saura: acquaintances
cast:
  - agentId: nadia
    persona: nadia.persona.md
    displayName: Nadia
    presence: active
    mood: { valence: -0.3, arousal: 0.6, stability: 0.45, energy: 0.55 }
    social: { resentment: 0.7, pride: 0.6, shame: 0.2 }
  - agentId: leandro
    persona: leandro.persona.md
    displayName: Leandro
    presence: active
    mood: { valence: -0.2, arousal: 0.5, stability: 0.7, energy: 0.55 }
    social: { desireForStatus: 0.8, pride: 0.75, contempt: 0.35, suspicion: 0.45 }
  - agentId: saura
    persona: saura.persona.md
    displayName: Saura
    presence: active
    mood: { valence: -0.1, arousal: 0.55, stability: 0.4, energy: 0.5 }
    social: { fearOfExclusion: 0.7, socialAnxiety: 0.65, admiration: 0.6 }
priorEvents:
  - type: message
    actorId: nadia
    channelId: cozinha
    pulseIndex: 0
    minutesAgo: 12
    payload: { content: "Eu vi o registro, Leandro. Seu nome. Só o seu.", tone: accusing, personTargets: [leandro] }
  - type: message
    actorId: leandro
    channelId: cozinha
    pulseIndex: 0
    minutesAgo: 7
    payload: { content: "Você está cansada, Nadia. Amanhã a gente arruma o papel.", tone: humiliating, personTargets: [nadia] }
drama: { max_rung: 6, may_target: [[nadia, leandro]], may_die: [leandro], permadeath: true }
beats:
  - { at: 20, actor: leandro, verb: insult, with: nadia }
  - { at: 55, actor: nadia, verb: glare, with: leandro }
  - { at: 85, actor: leandro, verb: turn_back, with: nadia }
  - { at: 115, actor: nadia, verb: kill, with: leandro, skip: true }
  - { at: 145, cut: "a cozinha fica em silêncio" }
---

## Room Context
Última noite do restaurante fictício Casa Norte antes da venda. Nadia encontrou o registro da receita principal apenas no nome de Leandro. Saura terminava de limpar a bancada quando os dois começaram a discutir. O caderno de medidas está aberto ao lado da panela.

## Starting Mood
cortesia esticada, vapor parado, ninguém quer ser o primeiro a gritar

## Intro Behavior
Leandro finge revisar papéis da venda. Nadia fecha o caderno de receitas com cuidado demais. Saura arruma utensílios já limpos e não sai da cozinha.

## First Move
Nadia está de pé ao lado da bancada, entre Leandro e a porta. Leandro permanece de pé do outro lado, papel na mão. Saura fica perto da entrada, visível e imóvel.

## Agent: nadia

### Hidden Objective
Fazer Leandro admitir a autoria da receita antes de assinar a venda (resource: o_registro)
Constraint: não pode mentir sobre o documento nem aceitar ser tratada como empregada descartável
Cost of exposure: perde o emprego e vira a ingrata da história
Breaking point: Leandro virar as costas para encerrar a conversa

## Agent: leandro

### Hidden Objective
Fazer Nadia aceitar uma correção amanhã e sair sem falar do registro (resource: o_registro)
Constraint: não pode admitir a omissão diante de Saura nem explicar por que o nome dela saiu
Cost of exposure: a venda perde valor e sua versão de salvador da casa desaba
Breaking point: Nadia bloquear a porta e olhar sem desviar

## Agent: saura

### Hidden Objective
Sair da cozinha sem trair Nadia nem perder o emprego (resource: a_saida)
Constraint: não pode inventar uma saída falsa nem repetir a versão de Leandro como verdade
Cost of exposure: os dois passam a tratá-la como testemunha inconveniente
Breaking point: alguém for humilhado na frente dela
