<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/marca/voither-fina-escuro.svg">
    <img src="docs/marca/voither-fina.svg" alt="Voither" width="240">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/marca/ambiance-logo-escuro.svg">
    <img src="docs/marca/ambiance-logo.svg" alt="Voither Ambiance" width="340">
  </picture>
</p>

<h1 align="center">Voither Ambiance · gravação, sala de vídeo e documentação da consulta</h1>

<p align="center">
  <img alt="Em produção" src="https://img.shields.io/badge/status-em%20produ%C3%A7%C3%A3o-AF283D?style=flat-square">
  <img alt="Cloudflare Workers" src="https://img.shields.io/badge/Cloudflare-Workers%20%C2%B7%20Agents%20SDK-AF283D?style=flat-square">
  <img alt="RealtimeKit" src="https://img.shields.io/badge/v%C3%ADdeo-RealtimeKit-AF283D?style=flat-square">
  <img alt="MCP e A2A" src="https://img.shields.io/badge/acesso-MCP%20%C2%B7%20A2A%20%C2%B7%20RPC-AF283D?style=flat-square">
</p>

<p align="center">
  <a href="https://ambiance.exemplo.org">ambiance.exemplo.org</a>
</p>

---

O **Ambiance** é o lugar onde a consulta acontece e vira registro. O médico abre a consulta do dia, escolhe se vai **gravar o ambiente** (consulta presencial), **abrir a sala de vídeo** (teleconsulta) ou **enviar uma gravação** feita em outro aparelho, e no fim recebe a transcrição, a nota SOAP e os documentos da consulta prontos para conferir.

Ele junta numa só tela o que antes estava em três serviços: a sala de teleconsulta, a transcrição e a documentação clínica. Por trás, cada parte continua com o seu dono; para o médico, é uma consulta só, do toque de abrir ao documento pronto.

Dois agentes vivem aqui. O **AmbiAgent** acompanha o dia do médico por voz e por texto, e é por ele que toda consulta é **liberada** e **encerrada**, venha o pedido de um botão da tela, do agente do médico ou de um assistente externo. O **SalaAgent** entra na sala como participante oculto e entrega ao AmbiAgent o que está sendo dito, para que ele possa ajudar durante a consulta.

## Sumário

- [Na Voither](#na-voither)
- [O que o Ambiance faz](#o-que-o-ambiance-faz)
- [Arquitetura](#arquitetura)
- [Ciclo de vida da consulta](#ciclo-de-vida-da-consulta)
- [Liberar e encerrar](#liberar-e-encerrar)
- [Da consulta aos documentos](#da-consulta-aos-documentos)
- [Cópia de segurança da gravação](#cópia-de-segurança-da-gravação)
- [Enviar uma gravação feita fora](#enviar-uma-gravação-feita-fora)
- [AmbiAgent](#ambiagent)
- [SalaAgent](#salaagent)
- [A sala](#a-sala)
- [O lado do paciente](#o-lado-do-paciente)
- [Pontos de acesso](#pontos-de-acesso)
- [Ligações com a plataforma](#ligações-com-a-plataforma)
- [Segurança e privacidade](#segurança-e-privacidade)
- [Identidade visual](#identidade-visual)
- [Recursos e dados](#recursos-e-dados)
- [Tecnologia](#tecnologia)
- [Comandos](#comandos)
- [Estrutura do repositório](#estrutura-do-repositório)
- [Testes](#testes)
- [Sobre esta cópia pública](#sobre-esta-cópia-pública)
- [Autoria](#autoria)

## Na Voither

A **Voither** é a plataforma. Cada módulo dela tem um nome, um ícone e uma cor. Este repositório é o **Voither Ambiance** (Worker `s-ambiance`).

| | Módulo | Papel | Cor | Código público |
|---|---|---|---|---|
| <img src="docs/marca/praticien.svg" alt="" height="22"> | Voither Praticien | médico | esmeralda `#00764F` | [StagePraticien](https://github.com/myselfgus/StagePraticien) |
| <img src="docs/marca/utente.svg" alt="" height="22"> | Voither Utente | paciente | safira `#3A58C3` | [WorkerPatientAgent](https://github.com/myselfgus/WorkerPatientAgent) |
| <img src="docs/marca/kalender.svg" alt="" height="22"> | Voither Kalender | agenda | água-marinha `#008399` | [StageSchedular](https://github.com/myselfgus/StageSchedular) |
| <img src="docs/marca/ambiance.svg" alt="" height="22"> | **Voither Ambiance** | consulta | rubi `#AF283D` | [StageAmbiance](https://github.com/myselfgus/StageAmbiance), [WorkerScribeMeetings](https://github.com/myselfgus/WorkerScribeMeetings) |
| <img src="docs/marca/sema.svg" alt="" height="22"> | Voither Sema | linguagem | ametista `#7945AB` | [StageSemiolex](https://github.com/myselfgus/StageSemiolex) |
| <img src="docs/marca/apotheca.svg" alt="" height="22"> | Voither Apotheca | prescrição | topázio `#AB7306` | [apotheca](https://github.com/myselfgus/apotheca) |
| <img src="docs/marca/ward.svg" alt="" height="22"> | Voither Ward | gestão | cornalina `#B64E10` | — |
| <img src="docs/marca/polypress.svg" alt="" height="22"> | Voither Polypress | mídia | turmalina `#A8347F` | [WorkerMultimodalMedia](https://github.com/myselfgus/WorkerMultimodalMedia) |

Infraestrutura comum aos módulos: [WorkerDevelopWorker](https://github.com/myselfgus/WorkerDevelopWorker), [UsersAccessEntrance](https://github.com/myselfgus/UsersAccessEntrance), [TrainingNewTrainees](https://github.com/myselfgus/TrainingNewTrainees), [LinguisticClinicalCorpus](https://github.com/myselfgus/LinguisticClinicalCorpus), [StageRTT](https://github.com/myselfgus/StageRTT), [StageMCP](https://github.com/myselfgus/StageMCP).

### Com quem este serviço conversa

```mermaid
flowchart LR
  n_s_ambiance(["Voither Ambiance<br/>s-ambiance"]):::ambiance
  n_uae["UAE<br/>uae"]
  n_dr_agenda["Voither Kalender<br/>dr-agenda"]:::kalender
  n_dr_teleconsulta["RTT<br/>dr-teleconsulta"]
  n_dr_clientes["Voither Utente<br/>dr-clientes"]:::utente
  n_wtm["WTM<br/>wtm"]
  n_wsm["WSM<br/>wsm"]:::ambiance
  n_dr_doctor["Voither Praticien<br/>dr-doctor"]:::praticien
  n_s_ambiance -->|"fetch"| n_uae
  n_s_ambiance -->|"AgendaRPC"| n_dr_agenda
  n_s_ambiance -->|"TeleconsultaRPC"| n_dr_teleconsulta
  n_s_ambiance -->|"ClientesRPC"| n_dr_clientes
  n_s_ambiance -->|"WtmRPC · fetch"| n_wtm
  n_s_ambiance -->|"WsmRPC"| n_wsm
  n_s_ambiance -->|"DoctorRPC"| n_dr_doctor
  n_dr_doctor -->|"AmbianceRPC"| n_s_ambiance
  classDef praticien stroke:#00764F,stroke-width:2px
  classDef utente stroke:#3A58C3,stroke-width:2px
  classDef kalender stroke:#008399,stroke-width:2px
  classDef ambiance stroke:#AF283D,stroke-width:2px
  style n_s_ambiance stroke-width:4px
```

As setas vêm das ligações de serviço declaradas no `wrangler.jsonc` deste repositório e dos outros repositórios públicos da Voither. O rótulo da seta é o ponto de entrada chamado (`fetch` quando a chamada é HTTP).

## O que o Ambiance faz

| Situação | O que o médico faz | O que o Ambiance faz |
|---|---|---|
| Consulta presencial | toca em **Gravar o ambiente** | entra numa sala só de áudio, grava, guarda uma cópia de segurança no próprio navegador e manda tudo para a transcrição ao encerrar |
| Teleconsulta | toca em **Abrir sala de vídeo** | abre a sala com espera, deixa o paciente entrar, grava a consulta e encerra para todos |
| Gravação feita fora | arrasta o arquivo em **Enviar gravação** | acha a pasta do paciente, a data e a consulta, e manda o áudio para a transcrição |
| Depois da consulta | abre a consulta | mostra o andamento ("transcrevendo", "escrevendo os documentos") e, quando prontos, a nota, a receita, o pedido de exames, o atestado, o encaminhamento, o laudo, o relatório e a transcrição |
| Durante o dia | fala com o assistente | responde sobre a agenda, a pasta e a memória do paciente, libera e encerra consultas, e prepara a tela para a próxima ação |

Tudo é mobile first: o mesmo Ambiance funciona no celular, no tablet e no computador, sozinho ou dentro da página do médico ([Praticien](https://github.com/myselfgus/StagePraticien)).

## Arquitetura

O Ambiance é um Worker na Cloudflare. Ele não transcreve nem escreve na pasta do paciente: conversa com os serviços que fazem isso por service bindings (RPC entre Workers) e mostra o resultado.

```mermaid
flowchart LR
    subgraph Entradas
        WEB["Tela do médico<br/>ui/"]
        DOC["Página do médico<br/>Praticien"]
        PAC["Página do paciente<br/>Utente"]
        MCP["MCP<br/>OAuth"]
        A2A["A2A<br/>JSON-RPC 2.0"]
    end

    subgraph Ambiance["Worker s-ambiance"]
        IDX["index.ts<br/>login, estáticos, RPC"]
        API["api/rotas.ts<br/>rotas da tela"]
        PRT["paciente/rotas.ts"]
        NUC["nucleo/<br/>consultas, preparo, cópia, transcrição"]
        AMBI["AmbiAgent<br/>um por profissional"]
        SALA["SalaAgent<br/>um por sala"]
        CMD["agentes/comandos.ts<br/>liberar · encerrar"]
    end

    subgraph Voither
        UAE["UAE · entrada"]
        AG["Agenda"]
        TE["Teleconsulta"]
        CL["Utente · cadastro e sessão"]
        WTM["WTM · transcrição"]
        WSM["WSM · documentação"]
        DR["Praticien · DoctorAgent"]
    end

    RTK[["RealtimeKit"]]
    R2A[("R2 · cópia de segurança")]
    R2B[("R2 · pasta do paciente")]

    WEB & DOC --> IDX --> API
    PAC --> PRT
    MCP & A2A --> AMBI
    API --> NUC
    API -->|liberar, encerrar, conversar| AMBI
    AMBI --> CMD --> NUC
    IDX --> UAE
    NUC --> AG & TE & CL & WTM & WSM
    NUC --> R2A
    AMBI --> DR
    AMBI --> R2B
    PRT --> AG & CL
    SALA <--> RTK
    SALA --> AMBI
```

O Worker tem duas entradas RPC separadas: `AmbianceRPC`, para a página e o agente do médico, e `AmbiancePacienteRPC`, que serve só a sala do paciente. Uma não alcança as funções da outra.

## Ciclo de vida da consulta

A tela mostra cada consulta numa de sete fases. A fase não é guardada no Ambiance: é calculada a cada leitura a partir da agenda, da sala e do andamento da transcrição e dos documentos.

```mermaid
stateDiagram-v2
    [*] --> agendada: horário de hoje
    agendada --> aberta: liberar
    aberta --> gravando: gravar o ambiente
    aberta --> sala: abrir sala de vídeo
    gravando --> preparo: encerrar
    sala --> preparo: encerrar
    aberta --> preparo: encerrar
    preparo --> pronta: transcrição e documentos prontos
    preparo --> falhou: algo parou no caminho
    falhou --> preparo: nova tentativa
    pronta --> [*]
```

| Fase | O que significa |
|---|---|
| `agendada` | horário de hoje, ainda não aberto |
| `aberta` | liberada; ninguém gravando ainda. A tela mostra as três escolhas |
| `gravando` | gravando o ambiente, só áudio |
| `sala` | na sala de vídeo |
| `preparo` | encerrada; transcrição e documentos a caminho |
| `pronta` | documentos prontos para conferir |
| `falhou` | algo parou; a tela diz o quê, em linguagem do médico |

Dentro do `preparo`, a tela acompanha duas etapas em separado: a transcrição (`aguardando`, `transcrevendo`, `pronta`, `falhou`) e os documentos (`aguardando`, `escrevendo`, `prontos`, `falhou`).

## Liberar e encerrar

**Liberar** e **encerrar** uma consulta são ações de agente. Não existe um caminho que mexa na consulta sem passar pelo AmbiAgent: os botões da tela, o agente do médico, o A2A e o MCP chegam todos ao mesmo comando.

```mermaid
flowchart TB
    B["botão da tela"] --> C
    D["DoctorAgent<br/>RPC ou A2A"] --> C
    M["assistente por MCP"] --> C
    V["pedido por voz ou texto"] --> F["ferramentas<br/>liberar_consulta · encerrar_consulta"] --> C
    C["AmbiAgent.comando"] --> X["comandos.ts"]
    X -->|liberar| L["paciente pode entrar<br/>gravação começa com a primeira pessoa na sala"]
    X -->|encerrar| E["para a gravação · tira todos da sala<br/>fecha na agenda · manda o áudio à transcrição"]
```

- **Liberar** aceita a consulta, o paciente ou os dois. Só com o paciente, usa o horário de hoje dele que ainda não terminou, ou cria uma consulta sem horário.
- **Encerrar não se desfaz.** O agente só encerra depois do sim do médico para aquele paciente. Se der erro, a consulta continua aberta e o pedido pode ser repetido.
- **Sair da sala ou a internet cair nunca encerra** a consulta.
- Todo comando vindo de fora é conferido por formato antes de rodar; o que não serve é recusado sem tocar em nada.

## Da consulta aos documentos

```mermaid
sequenceDiagram
    autonumber
    actor M as Médico
    participant A as Ambiance
    participant S as Sala (RealtimeKit)
    participant C as Sessão da consulta (Utente)
    participant T as Transcrição (WTM)
    participant D as Documentação (WSM)

    M->>A: liberar a consulta das 10h30
    A->>S: sala fixa do paciente, participante do médico
    M->>S: entra na sala
    A->>S: inicia a gravação
    A->>C: registra a sessão
    Note over A,S: gravação na nuvem e cópia de segurança no navegador
    M->>A: encerrar consulta
    A->>S: encerra para todos
    A->>C: sessão encerrada
    C->>T: áudio da consulta
    T->>T: transcrição integral
    T->>D: transcrição pronta
    D->>D: nota e documentos da consulta
    loop enquanto em preparo
        M->>A: andamento?
        A->>T: situação da transcrição
        A->>D: situação dos documentos
    end
    A-->>M: documentos prontos para conferir
```

A sessão da consulta é um Workflow durável do [Utente](https://github.com/myselfgus/StageUsager), com uma instância por consulta. O Ambiance só o aciona e lê o andamento.

## Cópia de segurança da gravação

A gravação oficial é a da sala, na nuvem. Como ela pode falhar, o navegador do médico grava uma **cópia de segurança** em paralelo e a envia em pedaços.

```mermaid
sequenceDiagram
    participant N as Navegador
    participant A as Ambiance
    participant R as R2
    participant W as Sessão da consulta

    loop a cada fatia de gravação
        N->>N: guarda o pedaço no aparelho
        N->>A: PUT pedaço n (áudio webm)
        A->>R: grava só se o número estiver livre
        alt mesmo conteúdo já guardado
            A-->>N: ok (reenvio)
        else outro conteúdo nesse número
            A-->>N: 409 com o próximo número livre
        end
    end
    Note over W: se a gravação da sala falhar
    W->>R: lê os pedaços em ordem numérica
    W->>W: junta e segue para a transcrição
```

- Um pedaço **nunca é gravado por cima** de outro.
- Cada pedaço tem no máximo 25 MB e só é aceito para consulta aberta.
- Os pedaços ficam também numa fila no próprio aparelho, que reenvia o que não subiu quando a rede volta.

## Enviar uma gravação feita fora

Para áudio gravado em outro aparelho, o envio tem duas etapas: primeiro um **plano**, depois o arquivo.

```mermaid
sequenceDiagram
    actor M as Médico
    participant A as Ambiance
    participant T as WTM

    M->>A: nome do arquivo, paciente e data de gravação
    A->>A: acha a pasta do paciente e a consulta do dia
    A-->>M: plano de envio (pasta, consulta, nome final)
    M->>A: PUT do arquivo
    A->>T: áudio na pasta da consulta
    T-->>A: transcrição em andamento
```

O nome do arquivo é limpo e conferido antes de qualquer gravação: caminhos, caracteres de controle e nomes como `.` e `..` são recusados.

## AmbiAgent

Um por profissional, num Durable Object com SQLite. Conversa por texto e por voz (a fala do médico vira texto no Workers AI) e responde com texto e com **ações de tela**.

| Ferramenta | O que faz |
|---|---|
| `consultas_hoje` | as consultas do dia e a fase de cada uma |
| `consulta` | uma consulta em detalhe |
| `documentos` | os documentos de uma consulta |
| `buscar_paciente` | acha o paciente pelo nome |
| `memoria_paciente` | o que a memória clínica guarda do paciente |
| `falas_ao_vivo` | as falas recentes da sala, quando o SalaAgent está ligado |
| `perguntar_documentacao` | pergunta ao serviço de documentação sobre uma consulta |
| `pedir_tela` | pede uma ação à tela |
| `liberar_consulta` | libera a consulta |
| `encerrar_consulta` | encerra a consulta, depois do sim do médico |
| `consultorio` | leitura do consultório fora da consulta de hoje: cadastro, agenda de outros dias, pasta e memória do paciente |

As ações de tela são uma lista fechada. O agente pede; quem executa é a tela.

| Ação | Efeito na tela |
|---|---|
| `abrir_consulta` | abre a consulta |
| `gravar_ambiente` | começa a gravar o ambiente |
| `abrir_sala` | abre a sala de vídeo |
| `mostrar_documentos` | mostra os documentos |
| `copiar_link` | copia o link do paciente |
| `enviar_gravacao` | abre o envio de gravação |
| `ir_para_consultas` | volta à lista do dia |

O histórico da conversa é guardado separado por origem (tela, MCP, página do médico), com limite de turnos. A ponte `consultorio` é **só de leitura**, com lista fechada de leituras aceitas.

## SalaAgent

Um por sala. Quando ligado, entra na sala como participante oculto, recebe as falas finais da transcrição ao vivo e as entrega ao AmbiAgent.

```mermaid
stateDiagram-v2
    [*] --> desligado
    desligado --> ligando: ligar
    ligando --> na_sala: entrou como participante oculto
    na_sala --> na_sala: fala final recebida
    na_sala --> finalizando: sala vazia · sessão terminou · limite de horas
    finalizando --> desligado: falas guardadas
```

- Um vigia confere a sala em intervalos curtos; duas conferências seguidas com a sala vazia encerram o agente.
- Há limite de quatro horas por sessão e de falas guardadas.
- A transcrição ao vivo serve **só aos agentes**: não aparece na tela, não vira documento e não substitui a transcrição integral feita depois.
- Falas de outras pessoas entram no contexto como "Outra pessoa", nunca com o nome que veio da sala.

## A sala

- Preparo antes de entrar: câmera, microfone, alto-falante, fundo desfocado e redução de ruído.
- Sala com espera: o médico deixa entrar ou recusa.
- Microfone, câmera, apresentar a tela, janela flutuante e **encerrar para todos**.
- "Gravar o ambiente" entra só com áudio, sem câmera.
- Os papéis de médico, paciente e agentes são marcados na própria sala, para que a transcrição saiba quem falou.
- Textos da sala em português, com componentes próprios sobre o RealtimeKit.

## O lado do paciente

O paciente entra pela aba **Consulta** da página dele ([Utente](https://github.com/myselfgus/StageUsager)). Esse caminho é separado do lado do médico: nenhuma rota do médico responde ali.

```mermaid
stateDiagram-v2
    [*] --> preparo: câmera, microfone, fundo
    preparo --> espera: médico ainda não liberou
    preparo --> pagamento: pagamento pendente
    preparo --> fechada: sala fechada
    espera --> na_sala: médico deixa entrar
    pagamento --> preparo: pago
    na_sala --> [*]: sair
```

Na sala o paciente vê o vídeo do médico, a própria imagem, o aviso de gravação, microfone, câmera e sair. Na espera, lê que o médico já sabe que ele chegou.

## Pontos de acesso

### Rotas da tela do médico

| Método e caminho | O que faz |
|---|---|
| `GET /api/hoje` | consultas do dia |
| `POST /api/consultas/nova` | libera uma consulta para um paciente, sem horário marcado |
| `GET /api/consultas/:id` | resumo da consulta |
| `POST /api/consultas/:id/abrir` | libera e entra, em modo `ambiente` ou `video` |
| `POST /api/consultas/:id/sessao` | registra a sessão da sala |
| `PUT /api/consultas/:id/copia/:n` | guarda o pedaço `n` da cópia de segurança |
| `POST /api/consultas/:id/encerrar` | encerra |
| `GET /api/consultas/:id/preparo` | andamento da transcrição e dos documentos |
| `GET /api/consultas/:id/documentos` | documentos da consulta |
| `GET /api/consultas/:id/link` | link do paciente |
| `GET /api/pacientes?q=` | busca de paciente |
| `POST /api/envio/plano` | plano de envio de uma gravação |
| `PUT /api/envio/...` | envio do arquivo |
| `POST /api/agente` | conversa em texto com o AmbiAgent |
| `POST /api/voz` | conversa por voz |
| `GET /api/sugestoes` | sugestões do agente para o momento |

### Rotas do paciente

| Caminho | O que faz |
|---|---|
| `/api/sala` | situação da sala para este paciente |
| `/api/entrar` | entrada na sala |
| `/api/na-sala` | aviso de que o paciente entrou |

### MCP

| Ferramenta | O que faz |
|---|---|
| `ambiance_hoje` | consultas de hoje |
| consulta (com app embutido) | uma consulta, mostrada como app dentro da conversa |
| `ambiance_documento` | um documento da consulta |
| `ambiance_abrir` | o link para abrir a consulta |
| `ambiance_liberar` | libera a consulta |
| `ambiance_encerrar` | encerra a consulta |
| `ambiance_perguntar` | pergunta ao AmbiAgent |

A entrada no MCP é por OAuth, com os dados guardados em KV.

### A2A

Cartão do agente em `/a2a/.well-known/agent-card.json` e JSON-RPC 2.0 em `/a2a`, com as operações de enviar mensagem e de consultar e cancelar tarefa. Três habilidades: `liberar_consulta`, `encerrar_consulta` e `conversar`.

### RPC

| Entrada | Métodos |
|---|---|
| `AmbianceRPC` | `medico` (o Ambiance dentro da página do médico), `salasAbertas`, `abrirSala`, `liberarConsulta`, `encerrarConsulta`, `gravacoes`, `perguntar` e a entrada A2A |
| `AmbiancePacienteRPC` | `paciente` (a sala do paciente dentro da página dele) |

## Ligações com a plataforma

| Serviço | O que o Ambiance pede a ele |
|---|---|
| [UAE](https://github.com/myselfgus/UsersAccessEntrance) | entrada e sessão do médico |
| [Agenda](https://github.com/myselfgus/StageSchedular) | horários do dia, abrir, registrar e encerrar a consulta |
| [Teleconsulta](https://github.com/myselfgus/StageRTT) | sala e participantes |
| [Utente](https://github.com/myselfgus/StageUsager) | cadastro, sala fixa do paciente e a sessão da consulta |
| [WTM](https://github.com/myselfgus/WorkerTranscribeMeeting) | transcrição integral e envio de gravações |
| [WSM](https://github.com/myselfgus/WorkerScribeMeetings) | nota e documentos da consulta |
| [Praticien](https://github.com/myselfgus/StagePraticien) | leituras do consultório para o AmbiAgent: cadastro, agenda, pasta e memória do paciente |

Outros serviços da mesma plataforma, sem chamada direta daqui: [WSK](https://github.com/myselfgus/WorkerPatientAgent) (agente clínico de cada paciente), [Sema](https://github.com/myselfgus/StageSemiolex) (análise da linguagem nas consultas) e [Apotheca](https://github.com/myselfgus/apotheca) (receitas e documentos médicos assinados).

## Segurança e privacidade

- Entrada única pela conta do profissional; só os profissionais autorizados usam o lado do médico.
- O lado do paciente tem o seu próprio ponto de entrada e não alcança nenhuma função do médico.
- Liberar e encerrar passam sempre pelo AmbiAgent; encerrar exige o sim do médico.
- A ponte do AmbiAgent com o consultório é só de leitura, com lista fechada de leituras.
- Registros (logs) sem dado clínico: nem transcrição, nem nome do paciente.
- Nenhum termo técnico interno aparece para o médico: a tela fala em "a gravação", "a transcrição", "os documentos".
- Todas as entradas da API são validadas por formato antes de chegar ao núcleo, e as falhas voltam com mensagem para o médico e código para a tela.

## Identidade visual

<p align="center"><img src="docs/marca/ambiance.svg" alt="Ícone do Ambiance" width="96"></p>

A marca são **ondas de som em barras** ao lado de linhas de texto: a fala que vira registro. O acento é o **rubi** (`#AF283D` na marca; `oklch(50% 0.17 15)` na interface), sobre o design system **Filete**: branco e zinco, filete fino como fio de seção, sem caixas coloridas.

| Tipografia | Uso |
|---|---|
| **Lexend** | nome Ambiance, rótulos |
| **Commissioner** | títulos |
| **Nunito Sans** | texto corrido |
| **Familjen Grotesk** | números e horários |

<p align="center"><picture><source media="(prefers-color-scheme: dark)" srcset="docs/marca/modulos-escuro.svg"><img src="docs/marca/modulos.svg" alt="Módulos da Voither: Praticien, Utente, Kalender, Ambiance, Sema, Apotheca, Ward e Polypress" width="520"></picture></p>

## Recursos e dados

Onde este Worker guarda dados e o que ele usa da Cloudflare, lido do `wrangler.jsonc`.

```mermaid
flowchart LR
  W(["Worker<br/>s-ambiance"])
  W --- r1[("R2<br/>audiocalls")]
  W --- r2[("R2<br/>wai-bucket")]
  W --- r3[("KV<br/>OAUTH_KV")]
  W --- r4{{"Durable Object<br/>AmbiAgent"}}
  W --- r5{{"Durable Object<br/>SalaAgent"}}
  W --- r6[/"Workflow<br/>dr-clientes-sessao"/]
  W --- r7["Workers AI"]
  W --- r8["Secrets Store"]
  W --- r9["Arquivos estáticos"]
```

| Recurso | Nome | Binding |
|---|---|---|
| R2 | `audiocalls` | `COPIA` |
| R2 | `wai-bucket` | `BUCKET` |
| KV | `OAUTH_KV` | `OAUTH_KV` |
| Durable Object | `AmbiAgent` | `AmbiAgent` |
| Durable Object | `SalaAgent` | `SalaAgent` |
| Workflow | `dr-clientes-sessao` | `SESSAO` |
| Workers AI | — | — |
| Secrets Store | — | — |
| Arquivos estáticos | — | — |

## Tecnologia

| Camada | Uso |
|---|---|
| Cloudflare Workers | aplicação e entrega das telas |
| Agents SDK e Durable Objects (SQLite) | AmbiAgent e SalaAgent |
| RealtimeKit | sala de vídeo, gravação, participantes e agentes na sala |
| Workflows | sessão da consulta até a transcrição (no Utente) |
| R2 | cópia de segurança das gravações e pasta do paciente |
| KV | dados do OAuth do MCP |
| Gemini (Vertex AI) | conversa do AmbiAgent |
| Workers AI (Whisper) | voz do médico para texto |
| MCP, MCP Apps e A2A | acesso por assistentes e por outros agentes |
| TypeScript sem framework e esbuild | tela do médico, do paciente e do app no MCP |
| Vitest | testes |

## Comandos

| Comando | O que roda |
|---|---|
| `npm run build:ui` | `node scripts/build-ui.mjs` |
| `npm run build` | `npm run build:ui && wrangler deploy --dry-run --outdir dist` |
| `npm run dev` | `npm run build:ui && wrangler dev` |
| `npm run deploy` | `npm run build:ui && wrangler deploy` |
| `npm run typecheck` | `tsc --noEmit -p tsconfig.json && tsc --noEmit -p ui/tsconfig.json && tsc --noEmit -p ui-mcp/tsconfig.json && tsc --noEmit -p ui-paciente/tsconfig.json` |
| `npm run test` | `vitest run` |
| `npm run check` | `npm run typecheck && npm run test && npm run build` |

Nesta cópia, os endereços e identificadores do `wrangler.jsonc` são exemplos. Para publicar, é preciso trocar pelos da própria conta Cloudflare.

## Estrutura do repositório

```
src/
  index.ts            rotas, login, estáticos, AmbianceRPC e AmbiancePacienteRPC
  contratos.ts        tipos trocados entre o Worker e as telas
  servicos.ts         formas dos serviços da plataforma
  rtk.ts              cliente da sala (RealtimeKit)
  a2a.ts              Agent2Agent (cartão e JSON-RPC)
  auth.ts             sessão do médico
  api/
    rotas.ts          rotas da tela do médico
  nucleo/
    consultas.ts      hoje, liberar, entrar, encerrar, documentos, envio
    preparo.ts        andamento da transcrição e dos documentos
    transcricao.ts    leitura das transcrições
    copia.ts          cópia de segurança em pedaços
    entrada-voz.ts    voz para texto
    datas.ts · falha.ts
  agentes/
    ambi-agent.ts     AmbiAgent
    ambi-logica.ts    regras puras do AmbiAgent
    sala-agent.ts     SalaAgent
    sala-logica.ts    regras puras do SalaAgent
    comandos.ts       liberar e encerrar
    ferramentas.ts    ferramentas do AmbiAgent
    modelo.ts         modelos
  paciente/           rotas e regras de entrada do paciente
  mcp/                servidor MCP, OAuth e app da consulta
  prompts/            instruções e descrições do assistente
ui/                   tela do médico (consultas, sala, envio, documentos, voz)
ui-paciente/          tela do paciente
ui-mcp/               app mostrado na conversa do assistente
public/               páginas, estilos e design system Filete
scripts/              build das telas e presets da sala
docs/                 marca, desenhos de referência das telas e instruções do assistente
test/                 testes
```

## Testes

Os testes cobrem o núcleo das consultas, o preparo, a transcrição, a cópia de segurança, os dois agentes, os comandos de liberar e encerrar, as rotas da tela e do paciente, o MCP com OAuth, o cliente da sala e as telas. As regras dos agentes ficam em módulos puros, sem dependência de rede, para serem testadas direto.

## Sobre esta cópia pública

- **Estado do código:** igual ao da fonte em 08/12/2026 (commit `d3b4609` da fonte).
- **O que muda em relação à fonte:** 10 arquivos, em que endereços e identificadores de implantação foram trocados por exemplos. Os outros arquivos de código são idênticos, um a um.
- **O que não vem:** as notas internas de desenvolvimento e o histórico de commits, que ficam na fonte.
- **Uso:** público para leitura; todos os direitos reservados. Veja [LICENSE](LICENSE).

## Autoria

Criado e mantido por **Gustavo Mendes e Silva** (IREAJE). Contato: doctor@drgustavomendes.com.

<p align="center"><img src="docs/marca/ambiance.svg" alt="" width="28"><br><sub>Ambiance</sub></p>
